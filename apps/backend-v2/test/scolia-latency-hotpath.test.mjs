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
test("readThrowState uses four SELECTs on one admission, preserves player and mode",async()=>{
 const queries=[];
 const db={async query(sql){
   queries.push(sql);
   if(sql.includes("physical_scoring_mode") && sql.includes("FROM `bd_prod_kiosks`"))return [{
     physical_kiosk_id:"4",runtime_club_id:"1",runtime_slug:"blindleia",physical_slug:"blindleia",
     physical_scoring_mode:"scolia",mode:"live",fallback_active:0,needs_reconciliation:0,turn_locked_until_takeout:0,
   }];
   if(sql.includes("FROM `bd_prod_matches`"))return [{id:"964",player_a_id:"11",player_b_id:"12",leg_id:"99",start_score:501,starting_player_id:"11",total_visits:1}];
   if(sql.includes("SELECT remaining_after"))return [{remaining_after:401}];
   if(sql.includes("FROM `bd_prod_scolia_visit_buffers`"))return [];
   throw Error("Unexpected SQL: "+sql);
 }};
 const sessions=new Sessions(db);
 const repository=new MySqlScoliaBridgeRepository(sessions,"bd_prod_","bd_prod_");
 const result=await repository.readThrowState("4");
 assert.equal(sessions.admissions,1);
 assert.equal(queries.length,4,"one physical/state, one leg/player, one remaining, one buffer");
 assert.equal(result.context.player_id,"12");
 assert.equal(result.context.remaining,401);
 assert.equal(result.buffer,null);
 assert.equal(result.board.mode,"live");
 assert.doesNotMatch(queries[0],/source_kiosk_id/,"PROD schema has no source_kiosk_id");
});

test("TEST hot path maps physical board through source_kiosk_id without touching PROD scoring tables",async()=>{
 const queries=[];
 const db={async query(sql){
   queries.push(sql);
   if(sql.includes("physical_scoring_mode"))return [{physical_kiosk_id:"4",runtime_club_id:"11",runtime_slug:"blindleia",physical_slug:"blindleia",physical_scoring_mode:"scolia",mode:"live",fallback_active:1,needs_reconciliation:1,turn_locked_until_takeout:0}];
   throw Error("No scoring SELECT expected in fallback: "+sql);
 }};
 const repository=new MySqlScoliaBridgeRepository(new Sessions(db),"bd_test_","bd_prod_");
 const result=await repository.readThrowState("17");
 assert.equal(queries.length,1);
 assert.match(queries[0],/p\.id=k\.source_kiosk_id/);
 assert.equal(result.board.physical_kiosk_id,"4");
 assert.equal(result.board.kiosk_id,"17");
 assert.equal(result.context,null);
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

test("third dart and bust remain correctable until genuine takeout; one canonical writer",async()=>{
 const board={mode:"live",fallback_active:0,needs_reconciliation:0,turn_locked_until_takeout:0};
 const context={match_id:"964",player_id:"11",remaining:40};
 let buffer=null;const writes=[],commands=[];
 const bridge={
   async readThrowState(){return {board,context,buffer:structuredClone(buffer)};},
   async boardContext(){return board;},
   async getVisitBuffer(){return structuredClone(buffer);},
   async saveVisitBuffer(value){buffer=structuredClone(value);},
   async clearVisitBuffer(){buffer=null;},
   async scoringContext(){return context;},
   async updateRuntimeStatus(){},
   async setTurnLocked(){},
   async findVisitByRequestKey(){return "71";},
   async queueCommand(...args){commands.push(args);return {};},
 };
 const processor=new ScoliaEventProcessor(bridge,{async recordVisit(value){writes.push(value);return {kind:"duplicate"};}});
 let sequence=100;const input=(type,payload)=>processor.processEvent({id:String(++sequence),kiosk_id:"4",club_id:"1",match_id:"964",event_type:type,provider_event_id:String(sequence),payload:{bridgeSequence:sequence,payload}});
 const bust=await input("THROW_DETECTED",{sector:"T20"});
 assert.equal(bust.meta.is_bust,true);assert.equal(writes.length,0);
 assert.equal((await input("THROW_DETECTED",{sector:"S20"})).status,"ignored");
 await assert.rejects(()=>processor.correctBufferedThrow("1","4",0,"S5",null,{expected_match_id:"965"}),/Kastserien er endret/);
 const corrected=await processor.correctBufferedThrow("1","4",0,"S5",null,{expected_match_id:"964",expected_player_id:"11",expected_bridge_sequence:101});
 assert.equal(corrected.dart.score,5);assert.equal(commands.length,1);
 await input("THROW_DETECTED",{sector:"S5"});
 await input("THROW_DETECTED",{sector:"D15"});
 assert.equal(writes.length,0);assert.equal(buffer.darts.length,3);
 await processor.correctBufferedThrow("1","4",2,"S10",null,{expected_bridge_sequence:104});
 await input("TAKEOUT_FINISHED",{falseTakeout:true});assert.equal(writes.length,0);
 await processor.recordScoliaVisit("4",{request_id:"scolia-seq-101-103-104"});assert.equal(writes.length,0);
 await input("TAKEOUT_FINISHED",{falseTakeout:false});assert.equal(writes.length,1);assert.equal(buffer,null);
 assert.deepEqual(writes[0].payload.darts,[{multiplier:"S",value:5},{multiplier:"S",value:5},{multiplier:"S",value:10}]);
 await input("TAKEOUT_FINISHED",{});assert.equal(writes.length,1);
});
