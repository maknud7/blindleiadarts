import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { bindAsyncSocketEvents } from "./socket-events.js";

test("socket listeners catch rejected async processing instead of crashing the bridge", async () => {
  const socket = new EventEmitter();
  const failures = [];
  let delivered = 0;
  bindAsyncSocketEvents(socket, {
    message: async () => { throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); },
    open: async () => { delivered += 1; },
  }, (phase, error) => failures.push({ phase, code: error.code }));

  assert.doesNotThrow(() => socket.emit("message", "test"));
  socket.emit("open");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(failures, [{ phase: "message", code: "ENOSPC" }]);
  assert.equal(delivered, 1);
});

test("socket listeners catch synchronous errors too", async () => {
  const socket = new EventEmitter();
  const failures = [];
  bindAsyncSocketEvents(socket, {
    close: () => { throw new TypeError("unexpected"); },
  }, (phase, error) => failures.push([phase, error.name]));
  socket.emit("close");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(failures, [["close", "TypeError"]]);
});
