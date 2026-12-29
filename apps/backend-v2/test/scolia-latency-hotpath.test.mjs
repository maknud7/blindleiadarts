import test from "node:test";
import assert from "node:assert/strict";
import { requestDbPriority } from "../dist/mysql/db-priority.js";
import { MySqlScoliaBridgeRepository } from "../dist/mysql/scolia-bridge-repository.js";
import { ScoliaEventProcessor } from "../dist/service/scolia-event-processor.js";

class Sessions {
  constructor(db) { this.db=db; this.admissions=0; }
  async withConnection(fn) { this.admissions++; return fn(this.db); }
  async withTransaction(fn) { this.admissions++; return fn(this.db); }
}
test("Scolia scoring takes priority over status polling",()=>{
  assert.equal(requestDbPriority("POST","/v1/scolia/bridge/events"),"critical");
  assert.equal(requestDbPriority("POST","/v1/scolia/bridge/drain"),"critical");
  assert.equal(requestDbPriority("POST","/v1/kiosks/BOARD/scolia/visit"),"critical");
  assert.equal(requestDbPriority("POST","/v1/scolia/bridge/commands/poll"),"background");
  assert.equal(requestDbPriority("GET","/v1/kiosks/BOARD/scolia/status"),"background");
});
test("status observations and ACKs are recorded at ingress; throws and takeout stay FIFO",async()=>{
 const writes=[];
 const db={
   async query(sql) {
     if(sql.includes("FROM `bd_prod_scolia_board_settings`")) return [{physical_kiosk_id:"4",club_id:"1",club_slug:"blindleia",mode:"live"}];
     if(sql.includes("FROM `bd_prod_matches`")) return [{id:"964"}];
     throw Error("Unexpected: "+sql);
   },
   async execute(sql,params){writes.push({sql,params});return {affectedRows:1,insertId:"44"};}
 };
 const repo=new MySqlScoliaBridgeRepository(new Sessions(db),"bd_prod_","bd_prod_");
 for(const [type,status] of [["SBC_STATUS","processed"],["SBC_STATUS_CHANGED","processed"],["ACKNOWLEDGED","ignored"],["THROW_DETECTED","queued"],["TAKEOUT_FINISHED","queued"]]){
   writes.length=0;
   await repo.enqueueEvent("SERIAL",{id:type,type,payload:{boardStatus:"Ready",boardPhase:"Throw"}},"4");
   const event=writes.find(w=>w.sql.includes("INSERT IGNORE INTO"));
   assert.equal(event.params[9],status);
   const update=writes.find(w=>w.sql.includes("scolia_board_runtime"));
   if(status==="processed"){
     assert.match(update.sql,/board_phase=COALESCE\(board_phase,VALUES\(board_phase\)\)/);
     assert.equal(update.params[1],"Ready");
   } else assert.equal(update.params.length,1);
 }
});
test("readThrowState combines board, canonical player and buffer in one admission",async()=>{
 const db={async query(sql){
   if(sql.includes("FROM `bd_prod_kiosks`") && !sql.includes("scolia_board_settings"))return [{id:"4",club_id:"1",slug:"blindleia"}];
   if(sql.includes("FROM `bd_prod_kiosks`") && sql.includes("scolia_board_settings"))return [{id:"4",club_id:"1",slug:"blindleia",mode:"live"}];
   if(sql.includes("FROM `bd_prod_scolia_board_runtime`"))return [{fallback_active:0,needs_reconciliation:0,turn_locked_until_takeout:0}];
   if(sql.includes("FROM `bd_prod_matches`"))return [{id:"964",player_a_id:"11",player_b_id:"12",leg_id:"99",start_score:501,starting_player_id:"11"}];
   if(sql.includes("COUNT(*)"))return [{c:1}];
   if(sql.includes("SELECT remaining_after"))return [{remaining_after:401}];
   if(sql.includes("FROM `bd_prod_scolia_visit_buffers`"))return [];
   throw Error("Unexpected SQL: "+sql);
 }};
 const sessions=new Sessions(db);
 const repository=new MySqlScoliaBridgeRepository(sessions,"bd_prod_","bd_prod_");
 const result=await repository.readThrowState("4");
 assert.equal(sessions.admissions,1);
 assert.equal(result.context.player_id,"12");
 assert.equal(result.context.remaining,401);
 assert.equal(result.buffer,null);
});
test("already active game avoids redundant startMatch for each throw; fallback remains guarded",async()=>{
 const board={mode:"live",fallback_active:0,needs_reconciliation:0,turn_locked_until_takeout:0};
 let buffer=null,starts=0,context={match_id:"964",player_id:"11",remaining:501};
 const repository={
   async readThrowState(){return {board:{...board},context,buffer};},
   async saveVisitBuffer(b){buffer=structuredClone(b);},
 };
 const processor=new ScoliaEventProcessor(repository,{async startMatch(){starts++;context={match_id:"964",player_id:"11",remaining:501};}});
 const event={id:"1",kiosk_id:"4",club_id:"1",match_id:"964",event_type:"THROW_DETECTED",provider_event_id:"p1",payload:{payload:{sector:"T20"}}};
 const first=await processor.processEvent(event);
 assert.equal(first.status,"processed");
 assert.equal(buffer.darts.length,1);
 assert.equal(starts,0);
 board.fallback_active=1;
 assert.equal((await processor.processEvent({...event,id:"2"})).status,"ignored");
 assert.equal(buffer.darts.length,1);
 board.fallback_active=0;buffer=null;context=null;
 assert.equal((await processor.processEvent({...event,id:"3"})).status,"processed");
 assert.equal(starts,1);
 assert.equal(buffer.darts.length,1);
});
test("takeout cannot finalize a buffered visit during manual fallback",async()=>{
 const calls=[];
 const bridge={
   async boardContext(){return {mode:"live",fallback_active:1,needs_reconciliation:1};},
   async updateRuntimeStatus(){calls.push("status");},
   async getVisitBuffer(){throw Error("Must not load/finalize buffered darts in fallback");}
 };
 const processor=new ScoliaEventProcessor(bridge,{});
 const result=await processor.processEvent({id:"7",kiosk_id:"4",club_id:"1",event_type:"TAKEOUT_FINISHED",payload:{payload:{}}});
 assert.equal(result.status,"ignored");
 assert.deepEqual(calls,["status"]);
});
