import assert from "node:assert/strict";
import test from "node:test";
import {TournamentRuntimeRouter} from "../dist/runtime/tournament-runtime-router.js";
import {requestDbPriority} from "../dist/mysql/db-priority.js";
import {MatchProjectionJobs} from "../dist/mysql/match-projection-jobs.js";
const path="/v1/tournaments/42/projection-status";
function fixture({role="club_admin",clubs="3",environment="test",prefix="bd_test_",mode="test-write",armed=false,token="test",exists=true,enabled=true}={}){
 const reads=[],touches=[];
 const config={environment,mode,prodCanaryWritesEnabled:armed,prefixes:{runtime:prefix,identity:"bd_prod_",hardware:"bd_prod_"},realtime:{publishUrl:null,publishSecret:null,timeoutMs:1000}};
 const identity={findBySessionToken:async(t,touch)=>{touches.push(touch);return t==="test"?{role,admin_club_ids:clubs}:null}};
 const worker={statusForTournament:async id=>{reads.push(id);return exists?{tournament_id:id,club_id:"3",state:"completed",elo_enabled:true}:null}};
 const router=new TournamentRuntimeRouter(config,identity,{},{},{},enabled?worker:undefined);
 return {router,reads,touches,request:{headers:token?{authorization:"Bearer "+token}:{}}};
}
test("scoped TEST admin status is a background read and exposes no other club info",async()=>{
 const f=fixture();
 const r=await f.router.handle("GET",path,f.request);
 assert.equal(r.statusCode,200);assert.deepEqual(r.payload.projection,{tournament_id:"42",state:"completed",elo_enabled:true});
 assert.deepEqual(f.reads,["42"]);assert.deepEqual(f.touches,[false]);
 assert.equal(requestDbPriority("GET",path),"background");
 assert.equal(await f.router.handle("POST",path,f.request),null);
 const sup=fixture({role:"super_admin",clubs:""});assert.equal((await sup.router.handle("GET",path,sup.request)).statusCode,200);
});
test("projection status rejects unauthorized, cross-club and mismatched or readonly requests",async()=>{
 for(const [options,code] of [[{token:""},"authentication_required"],[{token:"invalid"},"invalid_session"],[{role:"player"},"admin_required"],[{clubs:"4"},"club_access_denied"],[{exists:false},"tournament_not_found"],[{environment:"prod"},"not_found"],[{prefix:"bd_prod_"},"not_found"],[{mode:"readonly"},"not_found"],[{enabled:false},"not_found"]]){
  const f=fixture(options);await assert.rejects(()=>f.router.handle("GET",path,f.request),e=>e.code===code);
  if(["authentication_required","invalid_session","admin_required","not_found"].includes(code))assert.deepEqual(f.reads,[]);
 }
});
test("PROD status works only on an armed PROD runtime and preserves club access",async()=>{
 const options={environment:"prod",prefix:"bd_prod_",mode:"prod-canary",armed:true};
 const f=fixture(options);
 assert.equal((await f.router.handle("GET",path,f.request)).statusCode,200);
 const denied=fixture({...options,clubs:"999"});
 await assert.rejects(denied.router.handle("GET",path,denied.request),e=>e.code==="club_access_denied");
 const readonly=fixture({...options,armed:false});
 await assert.rejects(readonly.router.handle("GET",path,readonly.request),e=>e.code==="not_found");
});
test("real MySQL read-only aggregate verifies pending vs completed and missing job history",{skip:process.env.PROJECTION_STATUS_MYSQL_TEST!=="1"},async()=>{
 const mysql=await import("mysql2/promise");
 const connection=await mysql.createConnection({host:"127.0.0.1",port:33306,user:"root",password:"projection-ci",database:"projection_ci"});
 try{
  await connection.query("CREATE TABLE bd_test_tournaments(id BIGINT PRIMARY KEY,club_id BIGINT,status VARCHAR(30),elo_enabled TINYINT)");
  await connection.query("CREATE TABLE bd_test_match_projection_jobs(match_id BIGINT PRIMARY KEY,tournament_id BIGINT,status ENUM('pending','completed','failed'),last_error VARCHAR(255),attempts INT,updated_at DATETIME(6),KEY(tournament_id))");
  await connection.query("INSERT INTO bd_test_tournaments VALUES(42,3,'completed',0),(43,3,'completed',1)");
  await connection.query("INSERT INTO bd_test_match_projection_jobs VALUES (1,42,'pending',NULL,0,NOW(6)),(2,42,'completed',NULL,0,NOW(6))");
  const db={query:async(sql,params)=>(await connection.query(sql,params))[0]};
  const worker=new MatchProjectionJobs({withConnection:async f=>f(db)},"bd_test_");
  assert.equal((await worker.statusForTournament("42")).state,"pending");
  assert.equal((await worker.statusForTournament("43")).state,"not_scheduled");
  await connection.query("UPDATE bd_test_match_projection_jobs SET status='pending',last_error='fixture error',attempts=1 WHERE match_id=1");
  assert.equal((await worker.statusForTournament("42")).state,"retrying");
  await connection.query("UPDATE bd_test_match_projection_jobs SET status='completed',updated_at=NOW(6) WHERE tournament_id=42");
  const result=await worker.statusForTournament("42");
  assert.equal(result.state,"completed");assert.equal(result.completed,2);assert.equal(result.elo_enabled,false);assert.ok(Date.parse(result.completed_at));
 }finally{await connection.end();}
});

