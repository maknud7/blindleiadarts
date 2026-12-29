import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { MySqlScoliaCommandRepository } from "../dist/mysql/scolia-command-repository.js";
import { loadRuntimeConfig } from "../dist/runtime/config.js";
import { ScoliaRuntimeRouter } from "../dist/runtime/scolia-runtime-router.js";

function config() {
  return loadRuntimeConfig({
    DB_HOST: "db.example.test",
    DB_NAME: "blindleia",
    DB_USERNAME: "test",
    DB_PASSWORD: "test",
    BD_BACKEND_V2_INTERNAL_TOKEN: "internal-test-token",
    BD_BACKEND_V2_MAX_CONNECTIONS: "1",
    BD_APP_ENV: "test",
    BD_BACKEND_V2_MODE: "test-write",
    DB_TABLE_PREFIX: "bd_test_",
    IDENTITY_TABLE_PREFIX: "bd_prod_",
    HARDWARE_TABLE_PREFIX: "bd_prod_",
  });
}

function snapshot(overrides = {}) {
  return {
    physical_status: {
      status: "Ready",
      age_seconds: 2,
      event_type: "SBC_STATUS_CHANGED",
      received_at: "2026-09-12 13:00:00.000",
    },
    bridge_heartbeat_age_seconds: 3,
    last_status_probe_age_seconds: 2,
    match_id: "91",
    last_visit: {
      id: "700000000000000001",
      match_id: "91",
      source: "scolia",
      darts: [],
    },
    latest_canonical_visit: {
      id: "700000000000000001",
      match_id: "91",
      source: "scolia",
    },
    buffer: null,
    queue: { queued: 0, processing: 0, processed: 1, ignored: 0, failed: 0, dead_letter: 0 },
    ...overrides,
  };
}

function routerWith({ uiSnapshot = snapshot(), board = {}, queueCommand, canUndoCompleted, undoCanonicalVisit } = {}) {
  const commands = {
    async kioskUiSnapshot() { return uiSnapshot; },
    async canUndoRecentCompletedCheckout(...args) { return canUndoCompleted ? canUndoCompleted(...args) : false; },
    async queueCommand(...args) {
      if (queueCommand) return queueCommand(...args);
      return { id: "1", type: String(args[2]) };
    },
  };
  const scoliaAdmin = {
    async getBoardSettings() {
      return {
        id: "17",
        mode: "live",
        connection_state: "connected",
        board_status: "Ready",
        fallback_active: 0,
        needs_reconciliation: 0,
        auto_fallback_to_manual: 1,
        ...board,
      };
    },
  };
  const kioskAuth = {
    async resolve() { return { club_id: "11", kiosk_id: "17", code: "BOARD" }; },
  };
  return new ScoliaRuntimeRouter(
    config(),
    {},
    commands,
    { async undoCanonicalVisit(...args) { return undoCanonicalVisit ? undoCanonicalVisit(...args) : {}; } },
    kioskAuth,
    { async resetPhase() {} },
    scoliaAdmin,
  );
}

function request(body = {}) {
  return {
    headers: { "x-kiosk-pairing-token": "paired" },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); },
  };
}

test("Scolia kiosk snapshot accepts MySQL JSON values that are already parsed", async () => {
  const nativeDarts = [{ multiplier: "T", value: 20 }];
  const db = {
    async query(sql) {
      if (sql.includes("FROM `bd_test_scolia_events`") && sql.includes("event_type,payload_json")) {
        return [{
          event_type: "SBC_STATUS_CHANGED",
          payload_json: { payload: { boardStatus: "Ready" } },
          received_at: "2026-09-12 13:00:00.000",
          age_seconds: 1,
        }];
      }
      if (sql.includes("last_bridge_heartbeat_at")) {
        return [{ bridge_heartbeat_age_seconds: 2, last_status_probe_age_seconds: null }];
      }
      if (sql.includes("FROM `bd_test_matches`")) return [];
      if (sql.includes("FROM `bd_test_scolia_visit_buffers`")) {
        return [{ match_id: null, player_id: null, darts_json: nativeDarts, updated_at: "2026-09-12 13:00:00.000" }];
      }
      if (sql.includes("GROUP BY processing_status")) return [];
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const sessions = { async withConnection(callback) { return callback(db); } };
  const repository = new MySqlScoliaCommandRepository(sessions, "bd_test_");
  const result = await repository.kioskUiSnapshot("11", "17");
  assert.equal(result.physical_status.status, "Ready");
  assert.deepEqual(result.buffer.darts, nativeDarts);
});

test("Scolia kiosk status fails closed when the physical status is stale", async () => {
  const router = routerWith({
    uiSnapshot: snapshot({
      physical_status: {
        status: "Ready",
        age_seconds: 21,
        event_type: "SBC_STATUS_CHANGED",
        received_at: "2026-09-12 13:00:00.000",
      },
    }),
  });

  const state = await router.kioskUiState("11", "17");
  assert.equal(state.board.effective_scoring_mode, "scolia");
  assert.equal(state.board.physical_status_fresh, false);
  assert.equal(state.board.physical_available, false);
  assert.equal(state.board.board_status, "Offline");
});

test("Scolia kiosk status exposes a fresh physical board and preserves BIGINT ids as strings", async () => {
  const router = routerWith();
  const state = await router.kioskUiState("11", "17");
  assert.equal(state.board.physical_available, true);
  assert.equal(state.board.board_status, "Ready");
  assert.equal(state.last_visit.id, "700000000000000001");
});

test("GET status rate-limits physical status probes", async () => {
  let queued = 0;
  const router = routerWith({
    uiSnapshot: snapshot({ last_status_probe_age_seconds: 2 }),
    queueCommand: async () => { queued += 1; return { id: "1" }; },
  });
  const result = await router.handle("GET", "/v1/kiosks/BOARD/scolia/status", request());
  assert.equal(result.statusCode, 200);
  assert.equal(queued, 0);
});

test("GET status refreshes the physical probe only after the relaxed interval", async () => {
  let queued = 0;
  const router = routerWith({
    uiSnapshot: snapshot({ last_status_probe_age_seconds: 15 }),
    queueCommand: async () => { queued += 1; return { id: "1" }; },
  });
  const result = await router.handle("GET", "/v1/kiosks/BOARD/scolia/status", request());
  assert.equal(result.statusCode, 200);
  assert.equal(queued, 1);
});

test("Platform v2 keeps TEST lease heartbeats alive through transient backend pressure", () => {
  const source = fs.readFileSync("apps/platform-v2/src/kiosk/useScoliaRuntime.ts", "utf8");
  assert.match(source, /STATUS_INTERVAL_MS = 2_000/);
  assert.match(source, /LEASE_HEARTBEAT_MS = 30_000/);
  assert.match(source, /heartbeatFailures\.current >= 4/);
  assert.match(source, /cause instanceof ApiError && cause\.status === 409/);
});

test("Scolia undo refuses to remove a latest manual visit", async () => {
  const router = routerWith({
    uiSnapshot: snapshot({
      last_visit: null,
      latest_canonical_visit: { id: "44", match_id: "91", source: "manual" },
    }),
  });
  await assert.rejects(
    () => router.handle("POST", "/v1/kiosks/BOARD/scolia/undo", request()),
    (error) => error?.code === "latest_visit_not_scolia" && error?.statusCode === 409,
  );
});

test("GAME SHOT may undo a completed checkout only when recent and same match", async () => {
  const calls = [];
  const router = routerWith({
    uiSnapshot: snapshot({ match_id: null, latest_canonical_visit: null, buffer: null }),
    canUndoCompleted: async (...args) => { calls.push(["gate", ...args]); return args[2] === "91"; },
    undoCanonicalVisit: async (...args) => { calls.push(["undo", ...args]); },
  });
  const result = await router.handle("POST", "/v1/kiosks/BOARD/scolia/undo", request({ expected_match_id: "91" }));
  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.data.action, "visit_undone");
  assert.deepEqual(calls, [["gate", "11", "17", "91"], ["undo", "17", "91"]]);
});

test("completed checkout undo rejects missing or stale match identity", async () => {
  const router = routerWith({
    uiSnapshot: snapshot({ match_id: null, latest_canonical_visit: null, buffer: null }),
    canUndoCompleted: async () => false,
  });
  for (const body of [{}, { expected_match_id: "90" }]) {
    await assert.rejects(
      () => router.handle("POST", "/v1/kiosks/BOARD/scolia/undo", request(body)),
      (error) => error?.code === "completed_checkout_undo_unavailable" && error?.statusCode === 409,
    );
  }
});

test("active-match undo refuses an expected match ID from a previous game", async () => {
  const router = routerWith();
  await assert.rejects(
    () => router.handle("POST", "/v1/kiosks/BOARD/scolia/undo", request({ expected_match_id: "90" })),
    (error) => error?.code === "match_changed" && error?.statusCode === 409,
  );
});

test("kiosk Scolia frontend calls backend-v2 directly and legacy PHP stays retired", () => {
  const source = fs.readFileSync("apps/kiosk/scolia-live-ux.js", "utf8");
  assert.equal(fs.existsSync("apps/api/kiosk-scolia-ui.php"), false, "legacy kiosk Scolia PHP endpoint must stay retired");
  assert.doesNotMatch(source, /kiosk-scolia-ui\.php/);
  assert.match(source, /\/kiosks\/\$\{encodeURIComponent\(code\)\}\/scolia\/\$\{encodeURIComponent\(action\)\}/);
  assert.match(source, /request\("status"\)/);
  assert.match(source, /request\("undo", \{ method: "POST"/);
});


test("Platform v2 never starts Scolia runtime for a manual board", () => {
  const workspace = fs.readFileSync("apps/platform-v2/src/kiosk/KioskWorkspace.tsx", "utf8");
  const hook = fs.readFileSync("apps/platform-v2/src/kiosk/useScoliaRuntime.ts", "utf8");
  assert.match(workspace, /scoring_mode \|\| "manual"\)\.toLowerCase\(\) === "scolia"/);
  assert.match(workspace, /enabled: scoliaConfigured/);
  assert.match(workspace, /kioskCode && scoliaConfigured && <ScoliaRuntimePanel/);
  assert.match(hook, /if \(!enabled\) \{/);
  assert.match(hook, /read\("testLeaseActive"\) === "1"\) await releaseLease\(\)/);
  assert.match(hook, /effectiveScoringMode: !enabled \|\| leaseFallback \|\| fallbackActive \? "manual"/);
});


test("Platform v2 Scolia realtime path keeps takeout as the player-switch boundary", () => {
  const workspace = fs.readFileSync("apps/platform-v2/src/kiosk/KioskWorkspace.tsx", "utf8");
  const realtimeHook = fs.readFileSync("apps/platform-v2/src/kiosk/useScoliaRealtimeInput.ts", "utf8");
  const bridge = fs.readFileSync("apps/scolia-bridge/server-router.js", "utf8");

  assert.match(realtimeHook, /event !== "scolia_input"/);
  assert.match(realtimeHook, /kiosk:\$\{kioskCode\}/);
  assert.match(workspace, /type === "THROW_DETECTED"/);
  assert.match(workspace, /type !== "TAKEOUT_FINISHED"/);
  assert.match(workspace, /setScoliaRealtimeDarts\(nextTurn\.darts\)/);
  assert.match(workspace, /optimisticManualSnapshot\(current, "per_dart", total, turn\.darts\)/);
  assert.match(workspace, /scoliaPendingRef\.current\.push/);
  assert.doesNotMatch(workspace, /enqueueScoliaRealtimeVisit/);
  assert.match(workspace, /manualQueueDepth > 0 \|\| scoliaTurnActive/);
  assert.match(bridge, /bridge_sequence: bridgeSequence/);
  assert.match(bridge, /kiosk_code: String\(route\.kiosk_code/);
});
