import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const source=fs.readFileSync("apps/player/portal-content.js","utf8");
const ctx=vm.createContext({esc:v=>String(v??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll('"',"&quot;"),formatDate:v=>String(v??"—")});
vm.runInContext(source.slice(source.indexOf("function resultLabel("),source.indexOf("async function loadPlayerProfile(")),ctx);
const matches=[{id:"11",tournament_id:17,tournament_name:"Mandagsserien #17",start_at:"2026-11-30",result:"win",round_label:"Round 5",opponent_name:"Tormod Haga",average:35.79,legs_won:2,legs_lost:1},{id:"10",tournament_id:17,tournament_name:"Mandagsserien #17",result:"loss",opponent_name:"Dan Christian Birkeland",average:null},{id:"9",tournament_id:16,tournament_name:"Mandagsserien #16",result:"draw",average:0,opponent_name:"<test>"}];
test("group history once per tournament with accessible compact entries",()=>{
 const html=ctx.renderHistoryRows(matches);
 assert.equal((html.match(/Mandagsserien #17/g)||[]).length,1);
 assert.equal((html.match(/class="match-history-group" open/g)||[]).length,1);
 assert.match(html,/Runde 5/);assert.match(html,/35,79/);assert.match(html,/2–1/);
 assert.match(html,/Dan Christian Birkeland/);assert.match(html,/&lt;test>/);assert.match(html,/0,00/);
 assert.match(html,/data-match-detail="11"/);assert.match(html,/—/);
 assert.doesNotMatch(html,/history-row-button|Round 5/);
});
test("limit complete tournament groups, never split matches",()=>{
 const html=ctx.renderHistoryRows(matches,{maxGroups:1});
 assert.match(html,/data-match-detail="11"/);assert.match(html,/data-match-detail="10"/);assert.doesNotMatch(html,/data-match-detail="9"/);
});
test("never fabricate a missing or 0-0 leg result",()=>{
 assert.equal(ctx.historyScore({legs_won:null,legs_lost:1}),null);
 assert.equal(ctx.historyScore({legs_won:0,legs_lost:0}),null);
 assert.equal(ctx.historyScore({legs_won:0,legs_lost:2}),"0–2");
});

test("collapsed tournament summary counts only the displayed selection",()=>{
 assert.equal(ctx.historyOutcomeSummary(matches),"1 seier · 1 tap · 1 uavgjort");
 assert.match(ctx.renderHistoryRows(matches),/1 seier · 1 tap/);
 assert.equal(ctx.historyOutcomeSummary([{result:"win"},{result:"win"}]),"2 seire");
});
test("PHP and Node history read existing match statistic leg totals on both player sides",()=>{
 const php=fs.readFileSync("apps/api/src/Repository/PlayerPortalRepository.php","utf8");
 const node=fs.readFileSync("apps/backend-v2/src/mysql/player-live-read-repository.ts","utf8");
 for(const src of [php,node]){
  assert.match(src,/msa\.legs_won AS player_a_legs/);
  assert.match(src,/msb\.legs_won AS player_b_legs/);
 }
 assert.match(php,/\$row\['legs_lost'\] = \$otherLegs === null/);
 assert.match(node,/legs_lost: otherLegs == null/);
});
