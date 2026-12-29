import assert from "node:assert/strict";
import test from "node:test";
import {maintenanceDay,MatchProjectionJobs} from "../dist/mysql/match-projection-jobs.js";

test("maintenance date respects Oslo time and summer time",()=>{
 assert.equal(maintenanceDay(new Date("2026-12-12T02:59:59Z")),null);
 assert.equal(maintenanceDay(new Date("2026-12-12T03:00:00Z")),"2026-12-12");
 assert.equal(maintenanceDay(new Date("2026-07-12T02:00:00Z")),"2026-07-12");
});
test("projection job is guarded and atomically upserted using supplied transaction",async()=>{
 const calls=[];
 const db={execute:async(sql,params)=>{calls.push({sql,params});return {affectedRows:1}}};
 const s={withTransaction:async f=>f(db),withConnection:async f=>f(db)};
 assert.throws(()=>new MatchProjectionJobs(s,"bd_other_"),/Invalid projection runtime prefix/);
 const worker=new MatchProjectionJobs(s,"bd_test_");
 // Writes are durable even before the worker's first tick.
 assert.equal(await worker.enqueue(db,"42"),true);
 assert.equal(calls.length,1);
 assert.match(calls[0].sql,/revision=revision\+1/);
 assert.deepEqual(calls[0].params,["42"]);
 const prod=new MatchProjectionJobs(s,"bd_prod_");
 await prod.enqueue(db,"43");
 assert.match(calls[1].sql,/bd_prod_match_projection_jobs/);
 assert.doesNotMatch(calls[1].sql,/bd_test_/);
});
test("nightly maintenance is idempotent and records audit without rewriting history",async()=>{
 let saved=false;const writes=[];
 const db={query:async sql=>sql.includes("SELECT run_day")?(saved?[{run_day:"2026-12-12"}]:[]):[{n:2}],execute:async(sql,params)=>{writes.push({sql,params});if(sql.includes("INSERT INTO"))saved=true;return {affectedRows:1}}};
 const s={withTransaction:async f=>f(db),withConnection:async f=>f(db)};
 const worker=new MatchProjectionJobs(s,"bd_test_");
 await worker.maintenance("2026-12-12");
 await worker.maintenance("2026-12-12");
 assert.equal(writes.length,2);
 assert.deepEqual(JSON.parse(writes[1].params[1]),{retried:1,elo_drift:2,season_drift:2,statistics_drift:2});
});


test("per-tournament status confirms completion only from committed jobs and never leaks another running job",async()=>{
 let row={id:"42",club_id:"1",tournament_status:"completed",elo_enabled:1,total:3,pending:3,completed:0,failed:0,retrying:0,attempts:0,completed_at:null};
 const calls=[];
 const db={query:async(sql,params)=>{calls.push({sql,params});return row?[row]:[];},execute:async()=>{throw Error("Status must not write");}};
 const worker=new MatchProjectionJobs({withConnection:async f=>f(db),withTransaction:async()=>{throw Error("Status must not use a transaction");}},"bd_test_");
 const state=async()=> (await worker.statusForTournament("42")).state;
 assert.equal(await state(),"pending");
 worker.runningTournamentId="99";assert.equal(await state(),"pending");
 worker.runningTournamentId="42";assert.equal(await state(),"running");
 worker.runningTournamentId=null;row.retrying=1;row.attempts=2;assert.equal(await state(),"retrying");
 row.failed=1;assert.equal(await state(),"failed");
 row={...row,tournament_status:"archived",failed:0};assert.equal(await state(),"blocked");
 row={...row,tournament_status:"completed",total:0,pending:0,completed:0};assert.equal(await state(),"not_scheduled");
 row={...row,total:3,pending:0,completed:3,failed:0,elo_enabled:0,completed_at:1798531200};
 const result=await worker.statusForTournament("42");
 assert.equal(result.state,"completed");assert.equal(result.elo_enabled,false);
 assert.equal(result.completed_at,new Date(1798531200000).toISOString());
 row.tournament_status="in_progress";assert.equal(await state(),"waiting_for_finish");
 assert.ok(calls.every(c=>c.params[0]==="42"&&c.sql.includes("WHERE t.id=?")&&!c.sql.includes("bd_prod_")));
 row=null;assert.equal(await worker.statusForTournament("42"),null);
});

