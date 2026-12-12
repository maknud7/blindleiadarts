import test from "node:test";import assert from "node:assert/strict";import fs from "node:fs";import vm from "node:vm";
const src=fs.readFileSync("packages/ui-assets/match-detail-card.js","utf8");
const ctx=vm.createContext({});
vm.runInContext(src.slice(src.indexOf("function esc("),src.indexOf("function n("))+src.slice(src.indexOf("function resolveLegStarterId("),src.indexOf("function visitSide(")),ctx);
const match={player_a_id:17,player_b_id:43,player_a_name:"Magnus",player_b_name:"Andre"};
test("leg start label follows actual starter for both sides, not winner",()=>{
 assert.equal(ctx.legStarterSide({starting_player_id:17,winner_player_id:43},match),"a");
 assert.equal(ctx.legStarterSide({starting_player_id:"43",winner_player_id:17},match),"b");
 assert.equal(ctx.legStarterName({starting_player_id:43},match),"Andre");
 const header=ctx.legVisitHeader({starting_player_id:43},match);
 assert.match(header,/<b>Andre<\/b><small class="bd-shared-start-label">Starter<\/small>/);
 assert.doesNotMatch(header,/<b>Magnus<\/b><small/);
});
test("missing or unrelated starting player stays unknown",()=>{
 for(const leg of [{},{starting_player_id:null},{starting_player_id:99}]){
  assert.equal(ctx.legStarterSide(leg,match),"");
  assert.match(ctx.legVisitHeader(leg,match),/Startrekkefølgen kan ikke fastslås/);
  assert.doesNotMatch(ctx.legVisitHeader(leg,match),/bd-shared-start-label/);
 }
});
test("visit order remains starter first when per-player visit numbers are equal",()=>{
 const visits=[{player_id:17,visit_number:1,id:1},{player_id:43,visit_number:1,id:2}];
 assert.equal(ctx.orderedLegVisits({starting_player_id:43},visits,match)[0].player_id,43);
});

const completed={status:"completed",start_score:101,winner_player_id:17};
const V=(player_id,visit_number,score,remaining_after,is_bust=false)=>({player_id,visit_number,score,remaining_after,is_bust});
test("equal visits mean loser started; imported A-first rows are reordered",()=>{
 const visits=[V(17,1,60,41),V(17,2,41,0),V(43,1,45,56),V(43,2,20,36)];
 assert.equal(ctx.resolveLegStarterId(completed,match,visits),43);
 assert.equal(ctx.orderedLegVisits(completed,visits,match)[0].player_id,43);
 assert.equal(ctx.orderedLegVisits(completed,visits,match).at(-1).player_id,17);
 assert.match(ctx.legVisitHeader(completed,match,visits),/<b>Andre<\/b><small class="bd-shared-start-label">Starter<\/small>/);
});
test("winner with one extra visit starts, including bust",()=>{
 const visits=[V(17,1,60,41),V(17,2,60,41,true),V(17,3,41,0),V(43,1,45,56),V(43,2,20,36)];
 assert.equal(ctx.resolveLegStarterId(completed,match,visits),17);
 assert.equal(ctx.resolveLegStarterId({...completed,starting_player_id:43},match,visits),43);
});
test("reject incomplete, inconsistent and noncompleted leg history",()=>{
 const valid=[V(17,1,60,41),V(17,2,41,0),V(43,1,45,56),V(43,2,20,36)];
 assert.equal(ctx.resolveLegStarterId(completed,match,valid.slice(1)),0);
 assert.equal(ctx.resolveLegStarterId(completed,match,[...valid,V(43,3,20,16),V(43,4,10,6)]),0);
 assert.equal(ctx.resolveLegStarterId({...completed,status:"in_progress"},match,valid),0);
 assert.equal(ctx.resolveLegStarterId(completed,match,[V(17,1,60,41),V(17,2,40,1),...valid.slice(2)]),0);
});
test("global numbering agrees with alternating order",()=>{
 const visits=[V(43,1,45,56),V(17,2,60,41),V(43,3,20,36),V(17,4,41,0)];
 assert.equal(ctx.resolveLegStarterId(completed,match,visits),43);
});
