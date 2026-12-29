import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const src = fs.readFileSync("apps/kiosk/app.js", "utf8");
const extract = (a,b) => src.slice(src.indexOf(a), src.indexOf(b,src.indexOf(a)));
function setup(a=501,b=501) {
  const snapshot = {state:"in_progress",kiosk:{scoring_mode:"scolia"},match:{id:4,status:"in_progress",best_of_legs:3,legs_to_win:2,current_player_id:1,current_leg:{id:8,leg_number:1,starting_player_id:1},player_a:{id:1,remaining:a,legs_won:0},player_b:{id:2,remaining:b,legs_won:0},recent_visits:[]}};
  const state={snapshot,kioskCode:"board",visitEpoch:0};
  const timers=[], renders=[], writes=[];
  const ctx=vm.createContext({state,window:{bdScoliaLiveInputAllowed:()=>true,dispatchEvent:()=>{}},CustomEvent:class{},render:()=>renders.push(state.snapshot),showToast:()=>{},setTimeout:fn=>{timers.push(fn);return timers.length},clearTimeout:()=>{},loadState:async()=>{},api:(...args)=>writes.push(args)});
  vm.runInContext(extract("function currentKiosk()", "function roundLabel(")+extract("function isCheckoutNumber", "function totalDarts")+extract("function optimisticVisitSnapshot","function visitQueueStorageKey")+extract("function resetScoliaInput()","function startPolling()"),ctx);
  ctx.resetScoliaInput();
  let seq=100;
  const event=(type,payload={},n=++seq)=>ctx.handleScoliaInput({bridge_sequence:n,message:{type,payload}});
  return {ctx,state,snapshot,event,writes,renders,timers};
}
test("each physical dart updates remaining immediately; real takeout clears and changes player, without any scoring POST",()=>{
 const {ctx,state,snapshot,event,writes}=setup();
 event("THROW_DETECTED",{sector:"T20"});
 assert.equal(ctx.scoliaPreviewRemaining(state.snapshot.match.player_a),441);
 assert.equal(state.snapshot.match.current_player_id,1);
 event("THROW_DETECTED",{sector:"S20"});
 assert.equal(ctx.scoliaPreviewRemaining(state.snapshot.match.player_a),421);
 event("THROW_DETECTED",{sector:"D20"});
 assert.equal(ctx.scoliaPreviewRemaining(state.snapshot.match.player_a),381);
 const canonical=ctx.optimisticVisitSnapshot(snapshot,{input_mode:"per_dart",darts_used:3,darts:Array.from(ctx.scoliaLiveDarts())}).snapshot;
 // Backend finished while darts are still in the board.
 ctx.acceptScoliaSnapshot(canonical);
 assert.equal(state.snapshot.match.current_player_id,1);
 event("TAKEOUT_FINISHED",{falseTakeout:true});
 assert.equal(ctx.scoliaLiveDarts().length,3);
 event("TAKEOUT_FINISHED",{falseTakeout:false});
 assert.equal(ctx.scoliaLiveDarts().length,0);
 assert.equal(state.snapshot.match.current_player_id,2);
 assert.equal(state.snapshot.match.player_a.remaining,381);
 // A delayed state read cannot restore previous thrower.
 ctx.acceptScoliaSnapshot(snapshot);
 assert.equal(state.snapshot.match.current_player_id,2);
 event("THROW_DETECTED",{sector:"T19"});
 assert.equal(ctx.scoliaPreviewRemaining(state.snapshot.match.player_b),444);
 ctx.acceptScoliaSnapshot(canonical);
 assert.equal(ctx.scoliaLiveDarts().length,1);
 event("TAKEOUT_FINISHED");
 assert.equal(state.snapshot.match.current_player_id,1);
 assert.equal(state.snapshot.match.player_b.remaining,444);
 assert.equal(ctx.scoliaLiveDarts().length,0);
 assert.equal(writes.length,0);
});
test("bust, checkout, duplicate input and empty takeout are safe",()=>{
 const {ctx,state,event}=setup(40,501);
 event("THROW_DETECTED",{sector:"T20"},101);
 event("THROW_DETECTED",{sector:"T20"},101);
 event("THROW_DETECTED",{sector:"S20"},102);
 assert.equal(ctx.scoliaLiveDarts().length,1);
 assert.equal(ctx.scoliaPreviewRemaining(state.snapshot.match.player_a),40);
 event("TAKEOUT_FINISHED",{},103);
 assert.equal(state.snapshot.match.current_player_id,2);
 event("TAKEOUT_FINISHED",{},104);
 assert.equal(state.snapshot.match.current_player_id,2);
 const next=setup(40,501);
 next.event("THROW_DETECTED",{sector:"D20"});
 assert.equal(next.ctx.scoliaPreviewRemaining(next.state.snapshot.match.player_a),0);
 next.event("TAKEOUT_FINISHED");
 assert.equal(next.state.snapshot.match.player_a.legs_won,1);
 assert.equal(next.state.snapshot.match.player_a.remaining,501);
 assert.equal(next.state.snapshot.match.current_player_id,2);
});
test("manual and fallback modes reject raw physical input",()=>{
 const {ctx,state,event}=setup();
 state.snapshot.kiosk.scoring_mode="manual";
 event("THROW_DETECTED",{sector:"T20"});
 assert.equal(ctx.scoliaLiveDarts(),null);
 state.snapshot.kiosk.scoring_mode="scolia";
 ctx.window.bdScoliaLiveInputAllowed=()=>false;
 event("THROW_DETECTED",{sector:"T20"});
 assert.equal(ctx.scoliaLiveDarts(),null);
});