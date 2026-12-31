import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const bridge = readFileSync(new URL('./server-router.js', import.meta.url),'utf8');
const app = readFileSync(new URL('../kiosk/app.js', import.meta.url),'utf8');
function section(s, start, end) {
  const i=s.indexOf(start), j=s.indexOf(end,i+1);
  assert(i>=0 && j>i);
  return s.slice(i,j);
}
test('slow writes and reordered previews do not block next throw or repeat a visit',async()=>{
  const run = new Function('assert', [
    "const realtimeWindows=new Map(),sent=[],calls=[];\nlet targetApi=async(base,path,opts)=>{sent.push(opts.body.realtime_input);return new Promise(resolve=>calls.push(resolve))};\n",
    section(bridge,'function scheduleRealtimeInput','async function flushSpoolPass'),
    "const state={snapshot:{match:{id:972,status:\"in_progress\",current_player_id:1,player_a:{id:1,remaining:501},player_b:{id:2,remaining:501}}},scoliaInput:{code:\"4\",sequence:0,pending:[],turn:null},kioskCode:\"4\",visitEpoch:0};\nconst window={bdScoliaLiveInputAllowed:()=>true}, isManual=()=>false,currentMatch=()=>state.snapshot.match,render=()=>{},notifyScoliaInput=()=>{},scheduleScoliaReconcile=()=>{};\n",
    app.split('\n').find(line=>line.startsWith('function dartScore')),
    section(app,'function resetScoliaInput','window.bdRenderScoliaPreview'),
    section(app,'function optimisticVisitSnapshot','function visitSnapshotMatches'),
    section(app,'function scoliaBool','function scoliaPreviewVisit'),
    section(app,'function handleScoliaInput','function startPolling()'),
    'return (async()=>{',
    `
const start=Date.now();
function send(i,sector,code='4'){scheduleRealtimeInput({target_api_base:'prod',kiosk_code:code,bridge_sequence:start+i,spooled_at:new Date().toISOString(),message:{type:sector?'THROW_DETECTED':'TAKEOUT_FINISHED',payload:{sector}}},Promise.resolve())}
send(1,'S20');send(2,'T20');send(3,'D10');send(4,null);send(5,'T19');send(6,'S4','3');
await new Promise(setImmediate);
assert.equal(sent.length,6);assert.equal(sent[5].message.bdEarlier.length,0);
handleScoliaInput(sent[1]);assert.equal(state.scoliaInput.turn.darts.length,2);
handleScoliaInput(sent[4]);assert.equal(currentMatch().player_a.remaining,401);assert.equal(currentMatch().current_player_id,2);
assert.equal(state.scoliaInput.turn.darts[0].value,19);assert.equal(state.scoliaInput.pending.length,1);
for(const i of [0,3,2,1,4])handleScoliaInput(sent[i]);
assert.equal(state.scoliaInput.turn.darts.length,1);assert.equal(state.scoliaInput.pending.length,1);
calls.forEach(done=>done());await new Promise(setImmediate);assert.equal(realtimeWindows.size,0);
resetScoliaInput();
handleScoliaInput(sent[4]);
assert.equal(state.scoliaInput.turn,null);
assert.equal(state.scoliaInput.pending.length,0);
assert.equal(currentMatch().player_a.remaining,401);`,
    '})();'
  ].join('\n'));
  await run(assert);
});
