import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = fs.readFileSync("apps/live/app.js", "utf8");
const stateSource = source.slice(source.indexOf("const state = {"), source.indexOf("function esc("));
const runtimeSource = source.slice(source.indexOf("// Decimal strings preserve exact database IDs"), source.lastIndexOf("\nupdateStandbyClock();"));
const flush = () => new Promise((resolve) => setImmediate(resolve));

function harness({ clubId = 7, active = false, boards = [] } = {}) {
  const reads = [], sockets = [], renderings = [], timers = [], paints = [], polls = [];
  const live = { club: { id: 7 }, tournament: { id: 99, status: "in_progress" }, boards };
  let isActive = active;
  class Socket {
    constructor(url) { this.url = url; this.handlers = {}; this.sent = []; sockets.push(this); }
    addEventListener(event, callback) { this.handlers[event] = callback; }
    send(data) { this.sent.push(JSON.parse(data)); }
    emit(event, value) { this.handlers[event]?.(value); }
    close() { this.emit("close"); }
  }
  const context = vm.createContext({
    window: { __BD_LIVE_CLUB__: { id: clubId } },
    clubSlug: "blindleia-dartklubb",
    WebSocket: Socket,
    setInterval: (fn) => { polls.push(fn); return polls.length; },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    api: (path) => {
      if (path === "/realtime/config") return Promise.resolve({ enabled: true, websocket_url: "wss://test.example/ws" });
      if (path.startsWith("/public/check-in-display")) return Promise.resolve({ active: false });
      return new Promise((resolve) => reads.push(() => resolve(isActive ? structuredClone(live) : null)));
    },
    el: { connectionLabel: { textContent: "" }, updatedAt: { textContent: "" } },
    render: (payload) => { runtime.state.payload = payload; renderings.push(payload); },
    renderBoards: (boards) => paints.push(structuredClone(boards)), renderPlayoff: () => {},
    setPhase: (phase) => vm.runInContext(`state.phase = ${JSON.stringify(phase)}`, context),
    renderCheckin: () => false, renderStandby: () => {}, markCheckinRefreshProblem: () => {},
    livePayloadIsRelevant: (payload) => Boolean(payload?.tournament),
  });
  const runtime = vm.runInContext(stateSource + runtimeSource + "\n({ state, load, startRealtime });", context);
  return { ...runtime, reads, live, sockets, renderings, timers, paints, polls, activate: () => { isActive = true; } };
}

const scoreEvent = { data: JSON.stringify({ type: "event", event: "snapshot", payload: { refresh: true } }) };

test("Display subscribes from its resolved club before an active tournament exists", async () => {
  const h = harness();
  await h.startRealtime();
  assert.equal(h.sockets.length, 1);
  h.sockets[0].emit("open");
  assert.equal(h.sockets[0].sent[0].channels[0], "club:7");
  assert.equal(h.reads.length, 1);
  h.reads.shift()();
  await flush();
  assert.equal(h.state.phase, "standby");
  h.activate();
  h.sockets[0].emit("message", scoreEvent);
  assert.equal(h.reads.length, 1);
  h.reads.shift()();
  await flush();
  assert.equal(h.state.phase, "live");
  assert.equal(h.renderings.length, 1);
});

test("Multiple scoring events during a read cause exactly one immediate follow-up", async () => {
  const h = harness({ active: true });
  await h.startRealtime();
  const first = h.load();
  for (let i = 0; i < 5; i++) h.sockets[0].emit("message", scoreEvent);
  assert.equal(h.reads.length, 1, "no parallel reads");
  h.reads.shift()();
  await first;
  await flush();
  assert.equal(h.reads.length, 1, "one follow-up without waiting for polling");
  h.reads.shift()();
  await flush();
  assert.equal(h.reads.length, 0);
  assert.equal(h.renderings.length, 2);
});

test("Slug-only display connects once a live read discovers the club", async () => {
  const h = harness({ clubId: 0, active: true });
  await h.startRealtime();
  assert.equal(h.sockets.length, 0);
  const initial = h.load();
  h.reads.shift()();
  await initial;
  await flush();
  assert.equal(h.sockets.length, 1);
});

test("Reconnect catches up immediately and cannot create duplicate sockets", async () => {
  const h = harness({ active: true });
  await Promise.all([h.startRealtime(), h.startRealtime()]);
  assert.equal(h.sockets.length, 1);
  h.sockets[0].emit("close");
  await h.startRealtime();
  assert.equal(h.sockets.length, 1);
  assert.equal(h.timers.length, 1);
  h.timers.shift()();
  await flush();
  assert.equal(h.sockets.length, 2);
  h.sockets[1].emit("open");
  assert.equal(h.reads.length, 1);
  h.reads.shift()();
  await flush();
  assert.equal(h.state.phase, "live");
});

const makeBoard = n => ({board_number:n,live_match:{id:String(100+n),leg_id:String(200+n),last_visit_id:null,status:"in_progress",current_player_id:"1",player_a:{id:"1",remaining:501},player_b:{id:"2",remaining:501}}});
const packet = (n,id,previous,a,b,current="2") => ({data:JSON.stringify({type:"event",event:"snapshot",payload:{refresh:true,score_patch:{match_id:String(100+n),leg_id:String(200+n),visit_id:String(id),previous_visit_id:previous===null?null:String(previous),player_a_id:"1",player_b_id:"2",remaining_a:a,remaining_b:b,current_player_id:current}}})});

test("four independent scores and throw markers paint immediately with zero snapshot GETs", async () => {
  const h=harness({active:true,boards:[1,2,3,4].map(makeBoard)});
  await h.startRealtime();
  const first=h.load(); h.reads.shift()(); await first;
  for(let n=1;n<=4;n++) h.sockets[0].emit("message",packet(n,300+n,null,501-n*20,501));
  assert.equal(h.reads.length,0);
  assert.equal(h.paints.length,4);
  assert.deepEqual(h.state.payload.boards.map(b=>b.live_match.player_a.remaining),[481,461,441,421]);
  assert.ok(h.state.payload.boards.every(b=>b.live_match.current_player_id==="2"));
  h.sockets[0].emit("message",packet(1,301,null,481,501));
  assert.equal(h.paints.length,4,"duplicate must not repaint or refresh");
});

test("a slow pre-score snapshot cannot overwrite newer directly delivered scores", async () => {
  const h=harness({active:true,boards:[makeBoard(1)]});
  await h.startRealtime();
  let first=h.load(); h.reads.shift()(); await first;
  const slow=h.load();
  h.sockets[0].emit("message",packet(1,301,null,441,501));
  h.sockets[0].emit("message",packet(1,302,301,441,421,"1"));
  assert.equal(h.state.payload.boards[0].live_match.player_b.remaining,421);
  h.reads.shift()(); await slow;
  assert.equal(h.state.payload.boards[0].live_match.player_a.remaining,441);
  assert.equal(h.state.payload.boards[0].live_match.player_b.remaining,421);
  assert.equal(h.reads.length,0);
});

test("a missed visit or changed leg falls back to the canonical snapshot", async () => {
  const h=harness({active:true,boards:[makeBoard(1)]});
  await h.startRealtime();
  const first=h.load(); h.reads.shift()(); await first;
  h.sockets[0].emit("message",packet(1,302,301,441,421));
  assert.equal(h.reads.length,1);
  assert.equal(h.state.payload.boards[0].live_match.player_a.remaining,501);
  h.reads.shift()(); await flush();
});

test("healthy subscribed socket reduces full reads, while disconnected and check-in retain 3s polling", async () => {
  const h=harness({active:true,boards:[makeBoard(1)]});
  await h.startRealtime();
  const first=h.load(); h.reads.shift()(); await first;
  h.sockets[0].emit("message",{data:JSON.stringify({type:"subscribed",channels:["club:7"]})});
  h.polls[0]();
  assert.equal(h.reads.length,0);
  h.state.lastFullRefreshAt-=12000;
  h.polls[0]();
  assert.equal(h.reads.length,1);
  h.reads.shift()(); await flush();
  h.state.phase="checkin";
  h.polls[0]();
  assert.equal(h.reads.length,1);
  h.reads.shift()(); await flush();
  h.sockets[0].emit("close");
  h.polls[0]();
  assert.equal(h.reads.length,1);
  h.reads.shift()(); await flush();
});
