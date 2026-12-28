import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = fs.readFileSync("apps/live/app.js", "utf8");
const stateSource = source.slice(source.indexOf("const state = {"), source.indexOf("function esc("));
const runtimeSource = source.slice(source.indexOf("async function load("), source.lastIndexOf("\nupdateStandbyClock();"));
const flush = () => new Promise((resolve) => setImmediate(resolve));

function harness({ clubId = 7, active = false } = {}) {
  const reads = [], sockets = [], renderings = [], timers = [];
  const live = { club: { id: 7 }, tournament: { id: 99, status: "in_progress" } };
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
    setInterval: () => 1,
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    api: (path) => {
      if (path === "/realtime/config") return Promise.resolve({ enabled: true, websocket_url: "wss://test.example/ws" });
      if (path.startsWith("/public/check-in-display")) return Promise.resolve({ active: false });
      return new Promise((resolve) => reads.push(() => resolve(isActive ? live : null)));
    },
    el: { connectionLabel: { textContent: "" } },
    render: (payload) => renderings.push(payload),
    setPhase: (phase) => vm.runInContext(`state.phase = ${JSON.stringify(phase)}`, context),
    renderCheckin: () => false, renderStandby: () => {}, markCheckinRefreshProblem: () => {},
    livePayloadIsRelevant: (payload) => Boolean(payload?.tournament),
  });
  const runtime = vm.runInContext(stateSource + runtimeSource + "\n({ state, load, startRealtime });", context);
  return { ...runtime, reads, live, sockets, renderings, timers, activate: () => { isActive = true; } };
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
