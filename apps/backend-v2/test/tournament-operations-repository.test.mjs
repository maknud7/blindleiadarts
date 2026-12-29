import assert from "node:assert/strict";
import test from "node:test";

import { MySqlTournamentOperationsRepository } from "../dist/mysql/tournament-operations-repository.js";

class ScriptedExecutor {
  constructor(handler) {
    this.handler = handler;
    this.executions = [];
    this.queries = [];
  }
  async query(sql, params = []) {
    this.queries.push({ sql, params });
    return this.handler(sql, params, false);
  }
  async execute(sql, params = []) {
    this.executions.push({ sql, params });
    const result = this.handler(sql, params, true);
    return result && !Array.isArray(result) ? result : { affectedRows: 1 };
  }
}

class FakeSessions {
  constructor(executor) {
    this.executor = executor;
    this.transactions = 0;
  }
  async withConnection(work) {
    return work(this.executor);
  }
  async withTransaction(work) {
    this.transactions += 1;
    return work(this.executor);
  }
}

function tournament(overrides = {}) {
  return {
    id: "9007199254740993",
    club_id: "8007199254740993",
    season_id: "7007199254740993",
    name: "Monday TEST",
    slug: "monday-test",
    status: "ready",
    start_at: "2026-09-14 18:30:00",
    end_at: null,
    auto_assign_enabled: "1",
    club_name: "Blindleia",
    club_slug: "blindleia",
    ...overrides,
  };
}

test("operations keeps BIGINT identifiers as decimal strings", async () => {
  const executor = new ScriptedExecutor((sql) => {
    if (sql.includes("FROM `bd_test_tournaments` t INNER JOIN `bd_test_clubs`")) return [tournament()];
    if (sql.includes("FROM `bd_test_tournament_board_reservations` r")) return [];
    if (sql.includes("FROM `bd_test_tournament_kiosks` tk")) return [];
    if (sql.includes("FROM `bd_test_matches` m") && sql.includes("player_a_registration_status")) return [];
    if (sql.includes("SELECT status,COUNT(*) AS c FROM `bd_test_matches`")) return [];
    if (sql.includes("WHERE m.tournament_id=? AND m.status='completed'")) return [];
    if (sql.includes("SELECT DISTINCT player_id FROM")) return [];
    throw new Error(`Unexpected SQL: ${sql}`);
  });
  const repository = new MySqlTournamentOperationsRepository(new FakeSessions(executor), "bd_test_");

  const snapshot = await repository.snapshot("9007199254740993");

  assert.equal(snapshot.tournament.id, "9007199254740993");
  assert.equal(snapshot.tournament.club_id, "8007199254740993");
  assert.equal(snapshot.tournament.season_id, "7007199254740993");
});

test("moving an in-progress match fails closed until the caller confirms it", async () => {
  const executor = new ScriptedExecutor((sql) => {
    if (sql.includes("WHERE m.id=? AND m.tournament_id=? LIMIT 1 FOR UPDATE")) {
      return [{
        id: "501",
        tournament_id: "10",
        status: "in_progress",
        kiosk_id: "1",
        player_a_id: "21",
        player_b_id: "22",
        player_a_name: "A",
        player_b_name: "B",
      }];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  });
  const sessions = new FakeSessions(executor);
  const repository = new MySqlTournamentOperationsRepository(sessions, "bd_test_");

  await assert.rejects(() => repository.moveMatch("10", "501", "2", false), (error) => {
    assert.equal(error.code, "match_move_confirmation_required");
    return true;
  });
  assert.equal(sessions.transactions, 1);
  assert.equal(executor.executions.length, 0);
});

test("moving a pending match is one transaction and clears Scolia transient state without retrying the write", async () => {
  const executor = new ScriptedExecutor((sql, params, execute) => {
    if (sql.includes("WHERE m.id=? AND m.tournament_id=? LIMIT 1 FOR UPDATE")) {
      return [{
        id: "501",
        tournament_id: "10",
        status: "pending",
        kiosk_id: null,
        player_a_id: "21",
        player_b_id: "22",
        player_a_name: "A",
        player_b_name: "B",
      }];
    }
    if (sql.includes("FROM `bd_test_kiosks` k") && sql.includes("LIMIT 1 FOR UPDATE")) {
      return [{ id: "2", board_number: "2", name: "Board 2" }];
    }
    if (sql.includes("WHERE kiosk_id=? AND id<>?")) return [];
    if (sql.includes("SELECT match_id FROM `bd_test_tournament_board_reservations`")) return [];
    if (execute) return { affectedRows: 1 };
    throw new Error(`Unexpected SQL: ${sql} ${JSON.stringify(params)}`);
  });
  const sessions = new FakeSessions(executor);
  const repository = new MySqlTournamentOperationsRepository(sessions, "bd_test_");

  const moved = await repository.moveMatch("10", "501", "2", false);

  assert.equal(moved.match_id, "501");
  assert.equal(moved.kiosk_id, "2");
  assert.equal(moved.status, "assigned");
  assert.equal(sessions.transactions, 1);
  assert.equal(executor.executions.filter((entry) => entry.sql.includes("UPDATE `bd_test_matches` SET kiosk_id=?")).length, 1);
  assert.equal(executor.executions.filter((entry) => entry.sql.includes("scolia_visit_buffers")).length, 1);
  assert.equal(executor.executions.filter((entry) => entry.sql.includes("turn_locked_until_takeout")).length, 1);
});


function overrideFixture({status = "assigned", hasLegs = 0, busy = [], candidates = ["501","502","503"]} = {}) {
  const base = {
    "501": { id:"501",status,kiosk_id:"2",starts_at:null,has_legs:hasLegs,player_a_id:"21",player_b_id:"22" },
    "502": { id:"502",status:"pending",kiosk_id:null,player_a_id:"21",player_b_id:"23" },
    "503": { id:"503",status:"pending",kiosk_id:null,player_a_id:"24",player_b_id:"25" },
  };
  let matches = structuredClone(base);
  const executor = new ScriptedExecutor((sql, params, execute) => {
    if (sql.includes("t.status AS tournament_status")) return [{id:"2",board_number:2,club_id:"7",tournament_status:"in_progress"}];
    if (sql.includes("AS has_legs")) return [matches[params[0]]];
    if (sql.includes("SET kiosk_id=NULL,status='pending'")) {
      matches[params[0]].kiosk_id=null; matches[params[0]].status="pending"; return {affectedRows:1};
    }
    if (sql.includes("SELECT DISTINCT player_id FROM")) {
      const active = Object.values(matches).filter(m=>["assigned","in_progress"].includes(m.status));
      return [...new Set([...busy,...active.flatMap(m=>[m.player_a_id,m.player_b_id])])].map(player_id=>({player_id}));
    }
    if (sql.includes("AS dispatched_count") || sql.includes("AS last_finished")) return [];
    if (sql.includes("AS group_sort_order") && sql.includes("AND NOT EXISTS")) {
      assert.match(sql,/held\.id=m\.queue_deferred_until_match_id/);
      return candidates.map(id=>matches[id]).filter(m=>m.status==="pending" && (!m.queue_deferred_until_match_id || !["assigned","in_progress"].includes(matches[m.queue_deferred_until_match_id]?.status))).map(m=>({...m,player_a_name:"A",player_b_name:"B"}));
    }
    if (sql.includes("queue_deferred_until_match_id=NULL") && sql.includes("SET kiosk_id=?")) {
      const target=matches[params[1]]; if(target.status!=="pending" || target.kiosk_id!==null)return {affectedRows:0};
      target.kiosk_id=params[0]; target.status="assigned"; target.queue_deferred_until_match_id=null; return {affectedRows:1};
    }
    if (sql.includes("SET queue_deferred_until_match_id=?")) {
      matches[params[1]].queue_deferred_until_match_id=params[0]; return {affectedRows:1};
    }
    if (sql.includes("WHERE m.id=? LIMIT 1")) return [matches[params[0]]];
    throw new Error(`Unexpected SQL: ${sql} ${JSON.stringify(params)}`);
  });
  const sessions = { async withConnection(work){return work(executor)}, async withTransaction(work){
    const before=structuredClone(matches);
    try {return await work(executor)} catch(e){matches=before;throw e}
  }};
  return {repository:new MySqlTournamentOperationsRepository(sessions,"bd_test_"),executor,read:()=>matches};
}

test("admin override replaces an unstarted assignment and defers the prior match atomically",async()=>{
  const f=overrideFixture();
  const result=await f.repository.replaceAssignedMatch("10","501","2",null);
  assert.equal(result.replacement_match_id,"502"); // overlapping player is free after release
  assert.equal(f.read()["502"].status,"assigned");
  assert.equal(f.read()["502"].kiosk_id,"2");
  assert.equal(f.read()["501"].status,"pending");
  assert.equal(f.read()["501"].kiosk_id,null);
  assert.equal(f.read()["501"].queue_deferred_until_match_id,"502");
  assert.equal(f.executor.executions.length,3);
});

test("admin override respects explicitly chosen replacement and rejects stale or busy selections",async()=>{
  const f=overrideFixture();
  assert.equal((await f.repository.replaceAssignedMatch("10","501","2","503")).replacement_match_id,"503");
  const blocked=overrideFixture({busy:["24"]});
  await assert.rejects(()=>blocked.repository.replaceAssignedMatch("10","501","2","503"),e=>e.code==="no_replacement_match");
  assert.equal(blocked.read()["501"].status,"assigned");
  assert.equal(blocked.read()["501"].kiosk_id,"2");
  assert.equal(blocked.read()["503"].status,"pending");
});

test("no alternative rolls back the old assignment instead of dropping it",async()=>{
  const f=overrideFixture({candidates:["501"]});
  await assert.rejects(()=>f.repository.replaceAssignedMatch("10","501","2",null),e=>e.code==="no_replacement_match");
  assert.equal(f.read()["501"].status,"assigned");
  assert.equal(f.read()["501"].kiosk_id,"2");
});

test("started match or stale kiosk cannot be replaced, even with a valid replacement",async()=>{
  for(const f of [overrideFixture({status:"in_progress"}),overrideFixture({hasLegs:1})]){
    await assert.rejects(()=>f.repository.replaceAssignedMatch("10","501","2","503"),e=>e.code==="assignment_changed");
    assert.equal(f.executor.executions.length,0);
  }
  const stale=overrideFixture();
  await assert.rejects(()=>stale.repository.replaceAssignedMatch("10","501","4","503"),e=>e.code==="assignment_changed");
  assert.equal(stale.executor.executions.length,0);
});

test("held match becomes eligible once replacement completes",async()=>{
  const f=overrideFixture();
  await f.repository.replaceAssignedMatch("10","501","2",null);
  // Candidate selector used by both automatic assignment and reservation.
  const held = await f.repository.bestCandidateWith(f.executor,"10","7");
  assert.equal(held.id,"503");
  f.read()["502"].status="completed";
  assert.equal((await f.repository.bestCandidateWith(f.executor,"10","7")).id,"501");
});
