import test from "node:test";
import assert from "node:assert/strict";
import { ConnectionAdmission, requestDbPriority, withDbPriority, currentDbPriority } from "../dist/mysql/db-priority.js";

test("existing routes are classified on the server",()=>{
 assert.equal(requestDbPriority("POST","/v1/kiosks/ABC/start-match"),"critical");
 assert.equal(requestDbPriority("POST","/internal/v1/scoring/start-match"),"critical");
 assert.equal(requestDbPriority("POST","/v1/kiosks/ABC/next-match"),"critical");
 assert.equal(requestDbPriority("POST","/v1/kiosks/ABC/visit"),"critical");
 assert.equal(requestDbPriority("GET","/v1/kiosks/ABC/state"),"normal");
 assert.equal(requestDbPriority("GET","/v1/players/17"),"background");
 assert.equal(requestDbPriority("GET","/v1/matches/17/detail"),"background");
});
test("critical start overtakes waiting normal visits, no active transaction is interrupted, FIFO ties",async()=>{
 let now=0;
 const q=new ConnectionAdmission(1,5000,750,()=>now);
 const active=await q.acquire("background");
 const order=[];
 const jobs=["normal","normal","critical","background"].map((p,i)=>q.acquire(p).then(release=>{order.push(i);release()}));
 await Promise.resolve();
 assert.equal(q.snapshot().active,1);assert.equal(q.snapshot().queued,4);
 assert.deepEqual(order,[]);
 active();await Promise.all(jobs);
 assert.deepEqual(order,[2,0,1,3]);
 assert.equal(q.snapshot().active,0);
});
test("aging prevents low-priority starvation and release is idempotent",async()=>{
 let now=0;
 const q=new ConnectionAdmission(1,5000,750,()=>now);
 const release=await q.acquire("normal");
 const order=[];
 const old=q.acquire("background").then(r=>{order.push("old");r();r()});
 now=1600;
 const newer=q.acquire("critical").then(r=>{order.push("new");r()});
 release();release();await Promise.all([old,newer]);
 assert.deepEqual(order,["old","new"]);
 assert.equal(q.snapshot().active,0);assert.equal(q.snapshot().classes.background.max_wait_ms,1600);
});
test("timed out queued work cannot run later",async()=>{
 const q=new ConnectionAdmission(1,15);
 const release=await q.acquire("critical");
 await assert.rejects(q.acquire("background"),/capacity remained busy/);
 assert.equal(q.snapshot().classes.background.timeouts,1);
 release();assert.equal(q.snapshot().queued,0);assert.equal(q.snapshot().active,0);
});
test("concurrent request contexts do not leak priority",async()=>{
 await Promise.all([
   withDbPriority("critical",async()=>{await Promise.resolve();assert.equal(currentDbPriority(),"critical");await withDbPriority("background",async()=>{await Promise.resolve();assert.equal(currentDbPriority(),"background")});assert.equal(currentDbPriority(),"critical")}),
   withDbPriority("normal",async()=>{await Promise.resolve();assert.equal(currentDbPriority(),"normal")})
 ]);
 assert.equal(currentDbPriority(),"normal");
});

