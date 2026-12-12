import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";

const src = fs.readFileSync("apps/kiosk/app.js", "utf8");
const extract = (start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start)));
const state = { visitQueue: [], visitQueueRunning: false, visitQueueError: "", visitFinalPending: false, kioskCode: "board", visitEpoch: 0 };
const stored = new Map();
const timers = [];
const context = vm.createContext({ localStorage: { setItem: (k,v) => stored.set(k,v), getItem: k => stored.get(k), removeItem: k => stored.delete(k) }, setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout: () => {}, state, isManual: () => true, currentMatch: () => state.snapshot?.match, resetInput: () => {}, render: () => {}, renderVisitQueueStatus: () => {}, showToast: () => {}, newDeviceToken: () => String(Math.random()), api: () => { throw Error("stub"); }, console });
vm.runInContext(extract("function isCheckoutNumber", "function totalDarts") + extract("function hasPendingVisits", "function renderVisitQueueStatus") + extract("function enqueueOptimisticVisit", "async function submitSum"), context);
function snapshot(a = 501, b = 501, legs = 0) {
  return { match: { id: "10", status: "in_progress", best_of_legs: 3, legs_to_win: 2, player_a: { id: "1", remaining: a, legs_won: legs }, player_b: { id: "2", remaining: b, legs_won: 0 }, current_player_id: "1", current_leg: { id: "8", leg_number: 1, starting_player_id: "1" }, recent_visits: [] } };
}
const sum = (score, darts_used = 3) => ({ input_mode: "sum", score, darts_used });
test("optimistic turn, bust, checkout and next-leg starter agree with canonical rules", () => {
  const first = context.optimisticVisitSnapshot(snapshot(), sum(60));
  assert.equal(first.snapshot.match.player_a.remaining, 441);
  assert.equal(first.snapshot.match.current_player_id, "2");
  const bust = context.optimisticVisitSnapshot(snapshot(40), sum(60));
  assert.equal(bust.snapshot.match.player_a.remaining, 40);
  assert.equal(bust.snapshot.match.recent_visits[0].is_bust, 1);
  assert.equal(bust.snapshot.match.recent_visits[0].score, 60);
  const leg = context.optimisticVisitSnapshot(snapshot(40), sum(40, 1));
  assert.equal(leg.snapshot.match.player_a.legs_won, 1);
  assert.equal(leg.snapshot.match.player_a.remaining, 501);
  assert.equal(leg.snapshot.match.current_player_id, "2");
  assert.equal(leg.final, false);
  assert.equal(context.optimisticVisitSnapshot(snapshot(40, 50, 1), sum(40, 1)).final, true);
  assert.equal(context.optimisticVisitSnapshot(snapshot(150), sum(150, 1)), null);
  assert.equal(context.optimisticVisitSnapshot(snapshot(40), { input_mode: "per_dart", darts_used: 2, darts: [{ multiplier: "D", value: 20 }, { multiplier: "S", value: 0 }] }), null);
});
test("next player can score while the first write is pending; late response never rolls back display", async () => {
  state.snapshot = snapshot();
  const calls = [];
  context.api = (url, options) => new Promise(resolve => calls.push({ options, resolve }));
  context.enqueueOptimisticVisit(sum(60));
  assert.equal(state.snapshot.match.current_player_id, "2");
  context.enqueueOptimisticVisit(sum(100));
  assert.equal(state.snapshot.match.current_player_id, "1");
  assert.equal(state.snapshot.match.player_b.remaining, 401);
  assert.equal(calls.length, 1);
  calls[0].resolve(state.visitQueue[0].expected.snapshot);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);
  assert.equal(state.snapshot.match.player_b.remaining, 401);
  assert.notEqual(calls[0].options.body.request_id, calls[1].options.body.request_id);
  calls[1].resolve(state.visitQueue[0].expected.snapshot);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.visitQueue.length, 0);
  assert.equal(state.visitQueueRunning, false);
});

test("temporary error retains FIFO queue durably, allows next turn and retries same request automatically", async () => {
  Object.assign(state,{snapshot:snapshot(),visitQueue:[],visitQueueError:"",visitQueueConflict:false,visitStorageFailed:false,visitFinalPending:false,visitQueueRunning:false,visitRetryAttempts:0});
  const calls = [];
  context.api = (url,options) => {
    if (url.endsWith("/state")) return Promise.resolve(state.visitQueue[0].before.snapshot);
    return new Promise((resolve,reject) => calls.push({options,resolve,reject}));
  };
  context.enqueueOptimisticVisit(sum(60));
  const id = calls[0].options.body.request_id;
  calls[0].reject(Object.assign(new Error("busy"),{status:503}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.visitQueue.length,1);
  assert.equal(context.visitInputBlocked(),false);
  context.enqueueOptimisticVisit(sum(100));
  assert.equal(state.visitQueue.length,2);
  assert.equal(JSON.parse(stored.get("bd:pendingVisits:v1:board")).length,2);
  assert.equal(state.snapshot.match.player_b.remaining,401);
  assert.ok(timers.length);
  timers.pop()();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls[1].options.body.request_id,id);
  calls[1].resolve(state.visitQueue[0].expected.snapshot);
  await new Promise(resolve=>setImmediate(resolve));
  calls[2].resolve(state.visitQueue[0].expected.snapshot);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.visitQueue.length,0);
  assert.equal(stored.has("bd:pendingVisits:v1:board"),false);
});

test("start renders selected first throw locally but gates all writes until canonical acknowledgement", async () => {
  const startState = {snapshot:{state:"assigned",match:{...snapshot().match,status:"assigned"}},selectedStarter:"2",kioskCode:"board",visitEpoch:0,mutating:false};
  const renders=[], calls=[], notices=[];
  let finish;
  const cx=vm.createContext({state:startState,hasPendingVisits:()=>false,currentMatch:()=>startState.snapshot.match,isManual:()=>true,resetInput:()=>{},render:()=>renders.push(startState.snapshot.match.status),renderVisitQueueStatus:()=>{},showToast:m=>notices.push(m),api:(url,options)=>{calls.push(options);return new Promise(resolve=>finish=resolve)}});
  vm.runInContext(extract("async function startMatch()", "async function undo()"),cx);
  const work=cx.startMatch();
  assert.equal(startState.snapshot.match.current_player_id,"2");
  assert.equal(startState.snapshot.match.status,"in_progress");
  assert.equal(startState.matchStartPending,true);
  assert.equal(startState.mutating,true);
  assert.equal(calls[0].body.starting_player_id,"2");
  finish({state:"in_progress",match:{...startState.snapshot.match,current_leg:{starting_player_id:"2",leg_number:1}}});
  await work;
  assert.equal(startState.mutating,false);
  assert.equal(startState.matchStartPending,false);
  assert.equal(notices.length,0);
});
