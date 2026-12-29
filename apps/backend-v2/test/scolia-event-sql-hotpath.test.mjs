import test from "node:test";
import assert from "node:assert/strict";
import { MySqlScoliaBridgeRepository } from "../dist/mysql/scolia-bridge-repository.js";
import { ScoliaEventProcessor } from "../dist/service/scolia-event-processor.js";

class Sessions {
  constructor(db) { this.db = db; this.admissions = 0; }
  async withConnection(fn) { this.admissions += 1; return fn(this.db); }
  async withTransaction(fn) { this.admissions += 1; return fn(this.db); }
}

for (const [prefix, hardware, kioskId] of [
  ["bd_prod_", "bd_prod_", "4"],
  ["bd_test_", "bd_prod_", "17"],
]) {
  test(prefix + " active throw reads board, scoring context and buffer in four SQL statements", async () => {
    const queries = [];
    const db = {
      async query(sql) {
        queries.push(sql);
        if (sql.includes("physical_scoring_mode")) return [{
          physical_kiosk_id: "4", runtime_club_id: prefix === "bd_prod_" ? "1" : "11",
          runtime_slug: "blindleia", physical_slug: "blindleia",
          physical_scoring_mode: "scolia", mode: "live",
          fallback_active: 0, needs_reconciliation: 0, turn_locked_until_takeout: 0,
        }];
        if (sql.includes("FROM `" + prefix + "matches`")) return [{
          id: "964", player_a_id: "11", player_b_id: "12", leg_id: "99",
          start_score: 501, starting_player_id: "11", total_visits: 1,
        }];
        if (sql.includes("SELECT remaining_after")) return [{ remaining_after: 401 }];
        if (sql.includes("FROM `" + prefix + "scolia_visit_buffers`")) return [];
        throw Error("Unexpected SQL: " + sql);
      },
    };
    const session = new Sessions(db);
    const repo = new MySqlScoliaBridgeRepository(session, prefix, hardware);
    const state = await repo.readThrowState(kioskId);
    assert.equal(session.admissions, 1);
    assert.equal(queries.length, 4);
    assert.equal(state.context.player_id, "12");
    assert.equal(state.context.remaining, 401);
    assert.equal(state.board.physical_kiosk_id, "4");
    assert.equal(state.board.kiosk_id, kioskId);
    if (prefix === "bd_prod_") assert.doesNotMatch(queries[0], /source_kiosk_id/);
    else assert.match(queries[0], /p\.id=k\.source_kiosk_id/);
  });
}

test("manual fallback returns without loading visits or buffer", async () => {
  let calls = 0;
  const db = { async query(sql) {
    calls++;
    assert.match(sql, /physical_scoring_mode/);
    return [{
      physical_kiosk_id: "4", runtime_club_id: "1", runtime_slug: "blindleia",
      physical_slug: "blindleia", mode: "live", fallback_active: 1,
      needs_reconciliation: 1, turn_locked_until_takeout: 0,
    }];
  } };
  const repo = new MySqlScoliaBridgeRepository(new Sessions(db), "bd_prod_", "bd_prod_");
  const state = await repo.readThrowState("4");
  assert.equal(calls, 1);
  assert.equal(state.context, null);
  assert.equal(state.buffer, null);
});

test("three darts remain buffered, with exactly one canonical visit after takeout", async () => {
  let buffer = null;
  let starts = 0;
  const writes = [];
  const context = { match_id: "964", player_id: "11", remaining: 501 };
  const board = { mode: "live", fallback_active: 0, needs_reconciliation: 0, turn_locked_until_takeout: 0 };
  const bridge = {
    async readThrowState() { return { board, context, buffer: structuredClone(buffer) }; },
    async boardContext() { return board; },
    async saveVisitBuffer(value) { buffer = structuredClone(value); },
    async getVisitBuffer() { return structuredClone(buffer); },
    async scoringContext() { return context; },
    async clearVisitBuffer() { buffer = null; },
    async updateRuntimeStatus() {},
    async setTurnLocked() {},
    async findVisitByRequestKey() { return "1001"; },
  };
  const scoring = {
    async startMatch() { starts++; return { kind: "started" }; },
    async recordVisit(command) { writes.push(command); return { kind: "recorded" }; },
  };
  const processor = new ScoliaEventProcessor(bridge, scoring);
  const event = (id, type, sector) => ({
    id: String(id), kiosk_id: "4", club_id: "1",
    match_id: "964", event_type: type, provider_event_id: String(id),
    payload: { bridgeSequence: String(id), payload: type === "THROW_DETECTED" ? { sector } : {} },
  });
  await processor.processEvent(event(101, "THROW_DETECTED", "T20"));
  await processor.processEvent(event(102, "THROW_DETECTED", "T20"));
  await processor.processEvent(event(103, "THROW_DETECTED", "T20"));
  assert.equal(starts, 0, "do not start an already active match for every dart");
  assert.equal(buffer.darts.length, 3);
  assert.equal(writes.length, 0, "takeout, not third dart, commits the visit");
  await processor.processEvent(event(104, "TAKEOUT_FINISHED"));
  assert.equal(writes.length, 1);
  assert.equal(buffer, null);
  assert.equal(writes[0].payload.darts.length, 3);
  await processor.processEvent(event(105, "TAKEOUT_FINISHED"));
  assert.equal(writes.length, 1, "repeated takeout cannot write duplicate visit");
});
