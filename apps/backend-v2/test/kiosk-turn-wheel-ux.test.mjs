import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
const read = path => fs.readFileSync(path, "utf8");
const legacy = read("apps/kiosk/app.js");
const v2 = read("apps/platform-v2/src/kiosk/KioskWorkspace.tsx");

function legacyWheel(random, {previous=0}={}) {
  let match = {id: "42", status:"assigned",player_a:{id:"123",display_name:"A"},player_b:{id:"456",display_name:"B"}};
  const state = {mutating:false,starterSpinning:false,starterMethod:"manual",starterSpinAngle:previous,kioskCode:"KIOSK",selectedStarter:null};
  const wheel={style:{},offsetWidth:100};
  const timers=[], starts=[];
  const ctx=vm.createContext({state,currentMatch:()=>match,isManual:()=>true,renderAssigned:()=>{},
    document:{getElementById:()=>wheel},crypto:{getRandomValues:()=>[random]},window:{matchMedia:()=>({matches:false}),setTimeout:(f,delay)=>timers.push({f,delay})},
    startMatch:async()=>starts.push(state.selectedStarter),showToast:()=>{}});
  vm.runInContext(legacy.slice(legacy.indexOf("function chooseStarterMethod("),legacy.indexOf("async function startMatch(")),ctx);
  return {ctx,state,wheel,timers,starts,changeMatch:()=>{match={...match,id:"43"}}};
}
for (const [random,id,target] of [[0,"123",270],[1,"456",90]]) {
  test(`legacy wheel starts immediately and automatically starts selected ${id}`,()=>{
    const {ctx,state,timers,starts,wheel}=legacyWheel(random);
    ctx.chooseStarterMethod("wheel");
    assert.equal(state.starterSpinning,true);
    assert.equal(timers.length,1);
    assert.equal(timers[0].delay,2450);
    assert.equal(state.starterSpinAngle%360,target);
    assert.ok(state.starterSpinAngle>=720 && state.starterSpinAngle<1080);
    assert.equal(wheel.style.transform,`rotate(${state.starterSpinAngle}deg)`);
    assert.equal(starts.length,0);
    ctx.chooseStarterMethod("wheel"); assert.equal(timers.length,1);
    timers[0].f();
    assert.deepEqual(starts,[id]);
  });
}
test("legacy wheel never starts a replaced match",()=>{
  const {ctx,changeMatch,timers,starts}=legacyWheel(0);
  ctx.chooseStarterMethod("wheel");
  changeMatch();
  timers[0].f();
  assert.deepEqual(starts,[]);
});
test("react wheel preserves match identity, locks taps, cancels timer and passes winner to canonical start",()=>{
  assert.match(v2,/<AssignedView key=\{String\(match.id\)\}/);
  assert.match(v2,/window.clearTimeout\(timer.current\)/);
  assert.match(v2,/if \(blocked \|\| locked.current \|\| !match.id\) return/);
  assert.match(v2,/previous \+ 720 \+ \(\(target - previous % 360 \+ 360\) % 360\)/);
  assert.match(v2,/void start\(String\(player.id\)\)/);
  assert.match(v2,/body: \{ starting_player_id: starterId, expected_match_id: expectedMatchId \}/);
  assert.match(v2,/String\(current.id\) !== expectedMatchId/);
  assert.doesNotMatch(v2,/className=\{`turn-indicator/);
});
test("both kiosk surfaces use the full active card without a text marker and raise numeric keys without changing save actions",()=>{
  const css=read("apps/platform-v2/src/kiosk/kiosk-interactions.css");
  const oldCss=read("apps/kiosk/kiosk-fine-polish.css");
  assert.match(css,/\.match-view \.player-tile.active\s*\{[^}]*background: #08643e/);
  assert.doesNotMatch(css,/\.turn-indicator\b/); 
  assert.match(oldCss,/\.player-card \.throw-marker\s*\{\s*display: none !important/); 
  assert.doesNotMatch(read("apps/kiosk/index.html"),/class="throw-marker"[^>]*>[^<]+<\/span>/);
  assert.match(css,/\.keypad button.numeric-key-v2 \{ font-size: clamp\(25px, 5vw, 35px\)/);
  assert.match(oldCss,/\.player-card.active\s*\{[^}]*background: #08643e/);
  assert.match(oldCss,/button\[data-key\]:not\(\[data-key="del"\]\):not\(\[data-key="ok"\]\)/);
  assert.match(read("apps/kiosk/index.html"),/app.js\?v=20261229-turn-wheel-01/);
});
