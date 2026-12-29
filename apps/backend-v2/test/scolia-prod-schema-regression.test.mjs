import assert from "node:assert/strict";
import test from "node:test";

import { MySqlScoliaBridgeRepository } from "../dist/mysql/scolia-bridge-repository.js";
import { MySqlScoliaKioskRuntimeRepository } from "../dist/mysql/scolia-kiosk-runtime-repository.js";
import { ScoliaEventProcessor } from "../dist/service/scolia-event-processor.js";

class FakeSessions {
  constructor(db) { this.db = db; }
  async withConnection(callback) { return callback(this.db); }
  async withTransaction(callback) { return callback(this.db); }
}

function strictSchema(runtimePrefix, hardwarePrefix) {
  const sameScope = runtimePrefix === hardwarePrefix;
  const runtimeId = sameScope ? "4" : "17";
  const queries = [], writes = [];
  const db = {
    async query(sql, args = []) {
      queries.push({ sql, args });
      // Only TEST aliases have source_kiosk_id in the physical schema.
      if (sql.includes("FROM `bd_prod_kiosks`") && /\bsource_kiosk_id\b/.test(sql)) {
        throw new Error("Unknown column 'source_kiosk_id' in 'SELECT'");
      }
      if (sql.includes("FROM `" + runtimePrefix + "kiosks`") && !sql.includes("scolia_board_settings")) {
        if (!sameScope) assert.match(sql, /source_kiosk_id/);
        return [{ id: runtimeId, club_id: sameScope ? "1" : "11", slug: "blindleia", ...(!sameScope ? { source_kiosk_id: "4" } : {}) }];
      }
      if (sql.includes("FROM `" + hardwarePrefix + "kiosks`") && sql.includes("scolia_board_settings")) {
        assert.equal(args[0], "4");
        return [{ id: "4", club_id: "1", slug: "blindleia", scoring_mode: "scolia", mode: "live", auto_fallback_to_manual: 1 }];
      }
      if (sql.includes("FROM `" + runtimePrefix + "scolia_board_runtime`")) {
        return [{ connection_state: "connected", fallback_active: 1, needs_reconciliation: 1 }];
      }
      if (sql.includes("FROM `" + runtimePrefix + "matches`")) return [{ id: "964" }];
      throw new Error("Unexpected query: " + sql);
    },
    async execute(sql, args = []) {
      writes.push({ sql, args });
      return { affectedRows: 1, insertId: 0 };
    },
  };
  return { db, runtimeId, queries, writes };
}
for (const [runtime, hardware] of [["bd_prod_", "bd_prod_"], ["bd_test_", "bd_prod_"]]) {
  test(runtime + " Scolia bridge connected event resolves correct physical board", async () => {
    const { db, runtimeId, writes } = strictSchema(runtime, hardware);
    const repository = new MySqlScoliaBridgeRepository(new FakeSessions(db), runtime, hardware);
    const ctx = await repository.boardContext(runtimeId);
    assert.equal(ctx.physical_kiosk_id, "4");
    assert.equal(ctx.kiosk_id, runtimeId);
    assert.equal(ctx.mode, "live");
    assert.equal(ctx.fallback_active, 1);
    const processor = new ScoliaEventProcessor(repository, {});
    const result = await processor.processEvent({ id: "1", kiosk_id: runtimeId, club_id: ctx.club_id, event_type: "BRIDGE_CONNECTED", payload: {} });
    assert.equal(result.status, "processed");
    assert.ok(writes.some(({sql}) => sql.includes(runtime + "scolia_board_runtime")));
    assert.ok(!writes.some(({sql}) => /matches|visits/.test(sql)));
  });
  test(runtime + " Scolia disconnect uses correct schema and preserves active match fallback", async () => {
    const { db, runtimeId, writes } = strictSchema(runtime, hardware);
    const repository = new MySqlScoliaKioskRuntimeRepository(new FakeSessions(db), runtime, hardware);
    await repository.markDisconnected(runtimeId, "test disconnect");
    assert.equal(writes.length, 1);
    assert.match(writes[0].sql, new RegExp(runtime + "scolia_board_runtime"));
    assert.deepEqual(writes[0].args.slice(0,3), [runtimeId, 1, 1]);
  });
}
