import assert from "node:assert/strict";
import test from "node:test";

import { MySqlTournamentRuntimeRepository } from "../dist/mysql/tournament-runtime-repository.js";

class ScriptedExecutor {
  constructor(handler) {
    this.handler = handler;
    this.executions = [];
    this.queries = [];
  }
  async query(sql, params = []) {
    this.queries.push({ sql, params });
    return this.handler(sql, params);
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
  }
  async withConnection(work) {
    return work(this.executor);
  }
  async withTransaction(work) {
    return work(this.executor);
  }
}

function tournament(overrides = {}) {
  return {
    id: "10",
    club_id: "1",
    season_id: "2",
    name: "Monday #9",
    slug: "monday-9",
    status: "ready",
    start_at: "2026-09-14 18:30:00",
    end_at: null,
    registration_opens_at: null,
    registration_closes_at: null,
    max_players: "8",
    group_count: null,
    group_draw_mode: null,
    group_draw_seed: null,
    group_drawn_at: null,
    registration_state: "open",
    ...overrides,
  };
}

test("self-registration becomes waitlisted at max capacity and invalidates an old group draw", async () => {
  const executor = new ScriptedExecutor((sql, params, execute = false) => {
    if (sql.includes("FROM `bd_test_tournaments` t WHERE t.id=?")) return [tournament()];
    if (sql.includes("COUNT(*) AS cnt FROM `bd_test_matches`")) return [{ cnt: 0 }];
    if (sql.includes("SELECT club_id FROM `bd_test_players`")) return [{ club_id: "1" }];
    if (sql.includes("COUNT(*) AS cnt FROM `bd_test_tournament_players`")) return [{ cnt: 8 }];
    if (execute) return { affectedRows: 1 };
    throw new Error(`Unexpected SQL: ${sql}`);
  });
  const repository = new MySqlTournamentRuntimeRepository(new FakeSessions(executor), "bd_test_");

  const result = await repository.registerPlayer("10", "77", "player");

  assert.equal(result.status, "waitlisted");
  const upsert = executor.executions.find((entry) => entry.sql.includes("INSERT INTO `bd_test_tournament_players`"));
  assert.equal(upsert.params[2], "waitlisted");
  assert.ok(executor.executions.some((entry) => entry.sql.includes("DELETE FROM `bd_test_tournament_groups`")));
  assert.ok(executor.executions.some((entry) => entry.sql.includes("group_drawn_at=NULL")));
});

test("self-registration fails closed when registration is closed", async () => {
  const executor = new ScriptedExecutor((sql) => {
    if (sql.includes("FROM `bd_test_tournaments` t WHERE t.id=?")) return [tournament({ registration_state: "closed" })];
    if (sql.includes("COUNT(*) AS cnt FROM `bd_test_matches`")) return [{ cnt: 0 }];
    throw new Error(`Unexpected SQL: ${sql}`);
  });
  const repository = new MySqlTournamentRuntimeRepository(new FakeSessions(executor), "bd_test_");

  await assert.rejects(() => repository.registerPlayer("10", "77", "player"), (error) => {
    assert.equal(error.code, "registration_closed");
    return true;
  });
});

test("registration changes are locked after matches exist", async () => {
  const executor = new ScriptedExecutor((sql) => {
    if (sql.includes("FROM `bd_test_tournaments` t WHERE t.id=?")) return [tournament()];
    if (sql.includes("COUNT(*) AS cnt FROM `bd_test_matches`")) return [{ cnt: 1 }];
    throw new Error(`Unexpected SQL: ${sql}`);
  });
  const repository = new MySqlTournamentRuntimeRepository(new FakeSessions(executor), "bd_test_");

  await assert.rejects(() => repository.registerPlayer("10", "77", "player"), (error) => {
    assert.equal(error.code, "registration_locked_by_matches");
    return true;
  });
});

test("withdrawal promotes the oldest waitlisted player when capacity opens", async () => {
  let tournamentReads = 0;
  const executor = new ScriptedExecutor((sql, params, execute = false) => {
    if (sql.includes("FROM `bd_test_tournaments` t WHERE t.id=?")) {
      tournamentReads += 1;
      return [tournament()];
    }
    if (sql.includes("COUNT(*) AS cnt FROM `bd_test_matches`")) return [{ cnt: 0 }];
    if (sql.includes("COUNT(*) AS cnt FROM `bd_test_tournament_players`")) return [{ cnt: 7 }];
    if (sql.includes("WHERE tournament_id=? AND status='waitlisted'")) return [{ id: "55", player_id: "99" }];
    if (execute && sql.includes("SET status='withdrawn'")) return { affectedRows: 1 };
    if (execute) return { affectedRows: 1 };
    throw new Error(`Unexpected SQL: ${sql}`);
  });
  const repository = new MySqlTournamentRuntimeRepository(new FakeSessions(executor), "bd_test_");

  const result = await repository.withdrawPlayer("10", "77");

  assert.equal(tournamentReads, 2);
  assert.equal(result.status, "withdrawn");
  assert.equal(result.promoted_player_id, 99);
  assert.ok(executor.executions.some((entry) =>
    entry.sql.includes("SET status='registered'") && entry.params[0] === "55",
  ));
});

test("detaching completed unranked tournament reverts only its local season points",async()=>{
 const db=new ScriptedExecutor((sql,params,write)=>{
   if(write) return {affectedRows:sql.includes("season_ranking_events")?5:1};
   if(sql.includes("SELECT id,club_id,season_id"))return [tournament({status:"completed",elo_enabled:0})];
   if(sql.includes("SELECT id,club_id,status"))return [{id:"2",club_id:"1",status:"active"}];
   if(sql.includes("COUNT(*) AS c"))return [{c:0}];
   throw Error(sql);
 });
 const result=await new MySqlTournamentRuntimeRepository(new FakeSessions(db),"bd_test_").updateTournamentSeason("10",null,"2");
 assert.equal(result.season_id,null);
 assert.equal(result.season_points_reverted,5);
 assert.equal(db.executions.length,2);
 assert.deepEqual(db.executions[1].params,[null,"10"]);
 assert.ok(db.executions.every(x=>!x.sql.includes("DELETE")));
});
test("cannot detach tournament with applied ELO",async()=>{
 const db=new ScriptedExecutor((sql,params,write)=>{
   if(write)throw Error("unexpected write");
   if(sql.includes("SELECT id,club_id,season_id"))return [tournament({status:"completed",elo_enabled:0})];
   if(sql.includes("SELECT id,club_id,status"))return [{id:"2",club_id:"1",status:"active"}];
   if(sql.includes("elo_match_events"))return [{c:1}];
   if(sql.includes("COUNT(*) AS c"))return [{c:0}];
   throw Error(sql);
 });
 await assert.rejects(new MySqlTournamentRuntimeRepository(new FakeSessions(db),"bd_test_").updateTournamentSeason("10",null,"2"),e=>e.code==="season_projection_locked");
 assert.equal(db.executions.length,0);
});

test("tournament creation stores the ELO choice atomically and preserves the ranked default", async () => {
  for (const [input, expected] of [[{}, true], [{elo_enabled:true},true], [{elo_enabled:false},false], [{elo_enabled:0},false], [{elo_enabled:"0"},false], [{elo_enabled:1},true]]) {
    const db = new ScriptedExecutor((sql, params, write) => {
      if (sql.includes("FROM `bd_test_clubs`")) return [{id:"1",name:"Club"}];
      if (sql.includes("FROM `bd_test_seasons`")) return [{id:"2"}];
      if (write && sql.includes("INSERT INTO `bd_test_tournaments`")) return {affectedRows:1,insertId:10};
      throw new Error(sql);
    });
    const repo = new MySqlTournamentRuntimeRepository(new FakeSessions(db),"bd_test_");
    const result=await repo.createTournament("1",{name:"Klubbkveld",status:"draft",...input});
    assert.equal(result.elo_enabled,expected);
    assert.equal(db.executions.length,1);
    assert.match(db.executions[0].sql,/end_at,elo_enabled\)/);
    assert.equal(db.executions[0].params.at(-1),Number(expected));
    assert.equal(db.executions[0].params[1],"2");
  }
});

test("invalid ELO choice rejects tournament creation before any database operation",async()=>{
  const db=new ScriptedExecutor(()=>{throw Error("Unexpected database access");});
  const repo=new MySqlTournamentRuntimeRepository(new FakeSessions(db),"bd_test_");
  for(const invalid of [null,"false",2,{},[]]){
    await assert.rejects(()=>repo.createTournament("1",{name:"Test",elo_enabled:invalid}),e=>e.code==="invalid_elo_enabled");
  }
  assert.equal(db.executions.length,0);
  assert.equal(db.queries.length,0);
});
