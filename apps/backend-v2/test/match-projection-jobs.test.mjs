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
 assert.throws(()=>new MatchProjectionJobs(s,"bd_prod_"),/TEST-only/);
 const worker=new MatchProjectionJobs(s,"bd_test_");
 assert.equal(await worker.enqueue(db,"42"),false);
 worker.ready=true;
 assert.equal(await worker.enqueue(db,"42"),true);
 assert.equal(calls.length,1);
 assert.match(calls[0].sql,/revision=revision\+1/);
 assert.deepEqual(calls[0].params,["42"]);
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
