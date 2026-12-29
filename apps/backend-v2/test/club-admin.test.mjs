import assert from "node:assert/strict";
import test from "node:test";

import { MySqlIdentityAuthRepository } from "../dist/mysql/identity-auth-repository.js";
import { createHash } from "node:crypto";
import { MySqlClubAdminRepository } from "../dist/mysql/club-admin-repository.js";
import { ClubAdminRouter } from "../dist/runtime/club-admin-router.js";

function request(body = {}, authorization = "Bearer club-admin-session") {
  const raw = Buffer.from(JSON.stringify(body));
  return {
    headers: authorization === null ? {} : { authorization },
    async *[Symbol.asyncIterator]() { yield raw; },
  };
}

function config(mode = "test-write") {
  return {
    environment: "test",
    mode,
    host: "127.0.0.1",
    port: 18082,
    releaseSha: "test",
    internalToken: "internal",
    prodCanaryWritesEnabled: false,
    canonicalSideEffectsReady: true,
    prefixes: { runtime: "bd_test_", identity: "bd_prod_", hardware: "bd_prod_" },
    mysql: {
      host: "localhost", port: 3306, database: "test", username: "test", password: "test",
      connectTimeoutMs: 1000, idleConnectionTimeoutMs: 1000,
      budget: { maxConcurrentConnections: 1, acquireTimeoutMs: 1000 },
    },
    realtime: { websocketUrl: null, publishUrl: null, publishSecret: null, timeoutMs: 1000, publishEnabled: false },
  };
}

function identity(role = "super_admin") {
  const touches = [];
  return {
    touches,
    async findBySessionToken(token, touchSession) {
      touches.push(touchSession);
      if (token !== "club-admin-session") return null;
      return {
        id: "7", email: "admin@example.invalid", display_name: "Admin", role,
        is_active: 1, account_status: "active", contact_phone: null,
        player_id: null, player_display_name: null, player_club_id: null,
        member_id: null, admin_club_ids: "42", global_roles: "",
      };
    },
  };
}

function routerFixture({ mode = "test-write", role = "super_admin" } = {}) {
  const identityRepository = identity(role);
  const calls = [];
  const lookups = [];
  const lists = [];
  const matchCalls = [];
  const playerCreates = [];
  const clubs = {
    async list() {
      lists.push(true);
      return [{
        id: "90071992547409930",
        name: "Blindleia Dartklubb",
        slug: "blindleia-dartklubb",
        logo_url: null,
        kiosk_pairing_code: "BDK-1234",
        player_count: "17",
        kiosk_count: "4",
        active_tournament_count: "1",
      }];
    },
    async create(body) {
      calls.push(body);
      return { id: "90071992547409931", name: body.name, slug: "ny-klubb" };
    },
    async findByKioskPairingCode(code) {
      lookups.push(code);
      if (code !== "BDK-1234") return null;
      return {
        id: "90071992547409932",
        name: "Blindleia Dartklubb",
        slug: "blindleia-dartklubb",
        logo_url: null,
        kiosk_pairing_code: code,
        created_at: "2026-09-16 10:00:00",
        updated_at: "2026-09-16 10:00:00",
      };
    },
    async createLocalPlayer(clubId, body) {
      playerCreates.push([clubId, body]);
      return {
        id: "90071992547409950",
        club_id: clubId,
        display_name: body.display_name,
        nickname: body.nickname ?? null,
        is_active: 1,
        member_id: null,
      };
    },
    async listMatchCallsByClubId(clubId) {
      matchCalls.push(clubId);
      return [{
        id: "90071992547409941",
        tournament_id: "90071992547409942",
        tournament_name: "Mandagsserien",
        kiosk_id: "90071992547409943",
        round_label: "Runde 4",
        bracket_label: null,
        status: "assigned",
        best_of_legs: 5,
        legs_to_win: 3,
        player_a_id: "90071992547409944",
        player_a_name: "Spiller A",
        player_b_id: "90071992547409945",
        player_b_name: "Spiller B",
        kiosk_code: "BOARD-1",
        kiosk_name: "Skive 1",
        board_number: 1,
      }];
    },
  };
  return {
    router: new ClubAdminRouter(config(mode), identityRepository, clubs),
    identityRepository,
    calls,
    lookups,
    lists,
    matchCalls,
    playerCreates,
  };
}

test("club create is blocked in readonly mode before identity or repository access", async () => {
  const { router, identityRepository, calls } = routerFixture({ mode: "readonly" });
  await assert.rejects(
    router.handle("POST", "/v1/clubs", request({ name: "Ny klubb" })),
    (error) => error?.code === "backend_v2_read_only" && error?.statusCode === 403,
  );
  assert.deepEqual(identityRepository.touches, []);
  assert.deepEqual(calls, []);
});

test("shared PROD identity is read without session touch and BIGINT ids stay exact", async () => {
  const { router, identityRepository, calls } = routerFixture();
  const result = await router.handle("POST", "/v1/clubs", request({ name: "Ny klubb" }));
  assert.equal(result?.statusCode, 201);
  assert.equal(result?.payload.club.id, "90071992547409931");
  assert.deepEqual(identityRepository.touches, [false]);
  assert.deepEqual(calls, [{ name: "Ny klubb" }]);
});

test("club create preserves legacy authentication and super-admin boundary", async () => {
  {
    const { router, calls } = routerFixture();
    await assert.rejects(
      router.handle("POST", "/v1/clubs", request({ name: "Ny klubb" }, null)),
      (error) => error?.code === "missing_bearer_token" && error?.statusCode === 401,
    );
    assert.deepEqual(calls, []);
  }
  {
    const { router, calls } = routerFixture({ role: "player" });
    await assert.rejects(
      router.handle("POST", "/v1/clubs", request({ name: "Ny klubb" })),
      (error) => error?.code === "admin_required" && error?.statusCode === 403,
    );
    assert.deepEqual(calls, []);
  }
  {
    const { router, calls } = routerFixture({ role: "club_admin" });
    await assert.rejects(
      router.handle("POST", "/v1/clubs", request({ name: "Ny klubb" })),
      (error) => error?.code === "super_admin_required" && error?.statusCode === 403,
    );
    assert.deepEqual(calls, []);
  }
});

test("public kiosk connect is a read-only runtime lookup with legacy response contract", async () => {
  const { router, identityRepository, lookups } = routerFixture({ mode: "readonly" });
  const result = await router.handle("POST", "/v1/public/kiosk/connect", request({ code: " bdk-1234 " }, null));

  assert.equal(result?.statusCode, 200);
  assert.equal(result?.payload.ok, true);
  assert.equal(result?.payload.club.id, "90071992547409932");
  assert.equal(result?.payload.club.kiosk_pairing_code, "BDK-1234");
  assert.deepEqual(lookups, ["BDK-1234"]);
  assert.deepEqual(identityRepository.touches, []);
});

test("public kiosk connect preserves legacy validation and not-found errors", async () => {
  const { router, lookups } = routerFixture({ mode: "readonly" });

  const missing = await router.handle("POST", "/v1/public/kiosk/connect", request({ code: "   " }, null));
  assert.deepEqual(missing, {
    statusCode: 422,
    payload: {
      ok: false,
      error: { code: "kiosk_club_code_required", message: "A kiosk club code is required." },
    },
  });
  assert.deepEqual(lookups, []);

  const unknown = await router.handle("POST", "/v1/public/kiosk/connect", request({ code: "nope" }, null));
  assert.deepEqual(unknown, {
    statusCode: 404,
    payload: {
      ok: false,
      error: { code: "kiosk_club_code_invalid", message: "Club code was not found." },
    },
  });
  assert.deepEqual(lookups, ["NOPE"]);
});

test("club list read works in readonly mode without touching shared identity", async () => {
  const { router, identityRepository, lists } = routerFixture({ mode: "readonly" });
  const result = await router.handle("GET", "/v1/clubs", request({}, null));

  assert.equal(result?.statusCode, 200);
  assert.equal(result?.payload.ok, true);
  assert.equal(result?.payload.items[0].id, "90071992547409930");
  assert.equal(result?.payload.items[0].player_count, "17");
  assert.deepEqual(lists, [true]);
  assert.deepEqual(identityRepository.touches, []);
});

test("club match calls read works in readonly mode without touching shared identity", async () => {
  const { router, identityRepository, matchCalls } = routerFixture({ mode: "readonly" });
  const result = await router.handle("GET", "/v1/clubs/90071992547409940/match-calls", request({}, null));

  assert.equal(result?.statusCode, 200);
  assert.equal(result?.payload.ok, true);
  assert.equal(result?.payload.club_id, "90071992547409940");
  assert.equal(result?.payload.items[0].id, "90071992547409941");
  assert.equal(result?.payload.items[0].tournament_id, "90071992547409942");
  assert.equal(result?.payload.items[0].player_a_id, "90071992547409944");
  assert.deepEqual(matchCalls, ["90071992547409940"]);
  assert.deepEqual(identityRepository.touches, []);
});

test("club admin router owns only intended club surfaces", async () => {
  const { router } = routerFixture();
  assert.equal((await router.handle("GET", "/v1/clubs", request()))?.statusCode, 200);
  assert.equal((await router.handle("GET", "/v1/clubs/42/match-calls", request()))?.statusCode, 200);
  assert.equal(await router.handle("POST", "/v1/clubs/42/match-calls", request()), null);
  assert.equal(await router.handle("PATCH", "/v1/clubs", request()), null);
  assert.equal(await router.handle("POST", "/v1/clubs/42", request()), null);
  assert.equal(await router.handle("GET", "/v1/public/kiosk/connect", request()), null);
});

test("club list repository preserves legacy aggregate shape and TEST-only runtime scope", async () => {
  const queries = [];
  const db = {
    async query(sql, params) {
      queries.push({ sql, params });
      return [{
        id: "90071992547409930",
        name: "Blindleia Dartklubb",
        slug: "blindleia-dartklubb",
        logo_url: null,
        kiosk_pairing_code: "BDK-1234",
        player_count: 17,
        kiosk_count: "4",
        active_tournament_count: 1n,
      }];
    },
  };
  const sessions = {
    async withConnection(work) { return work(db); },
  };
  const repo = new MySqlClubAdminRepository(sessions, "bd_test_");
  const items = await repo.list();

  assert.equal(queries.length, 1);
  assert.equal(queries[0].params, undefined);
  assert.match(queries[0].sql, /`bd_test_clubs`/);
  assert.match(queries[0].sql, /`bd_test_players`/);
  assert.match(queries[0].sql, /`bd_test_kiosks`/);
  assert.match(queries[0].sql, /`bd_test_tournaments`/);
  assert.doesNotMatch(queries[0].sql, /bd_prod_/);
  assert.match(queries[0].sql, /p\.is_active=1/);
  assert.match(queries[0].sql, /k\.is_active=1/);
  assert.match(queries[0].sql, /t\.status IN \('draft','ready','in_progress'\)/);
  assert.match(queries[0].sql, /ORDER BY c\.name ASC/);
  assert.deepEqual(items, [{
    id: "90071992547409930",
    name: "Blindleia Dartklubb",
    slug: "blindleia-dartklubb",
    logo_url: null,
    kiosk_pairing_code: "BDK-1234",
    player_count: "17",
    kiosk_count: "4",
    active_tournament_count: "1",
  }]);
});

test("club repository matches legacy slug, nullable logo and pairing-code shape", async () => {
  const executed = [];
  const db = {
    async query(sql, params) {
      if (sql.includes("kiosk_pairing_code=?")) return [];
      if (sql.includes("WHERE id=?")) {
        return [{
          id: "90071992547409931", name: "Østre Å Æra", slug: "ostre-a-aera",
          logo_url: null, kiosk_pairing_code: executed[0].params[3],
          created_at: "2026-09-15 12:00:00", updated_at: "2026-09-15 12:00:00",
        }];
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
    async execute(sql, params) {
      executed.push({ sql, params });
      return { affectedRows: 1, insertId: "90071992547409931" };
    },
  };
  const sessions = {
    async withTransaction(work) { return work(db); },
    async withConnection(work) { return work(db); },
  };
  const repo = new MySqlClubAdminRepository(sessions, "bd_test_");
  const club = await repo.create({ name: "  Østre Å Æra  ", logo_url: "   " });

  assert.equal(executed.length, 1);
  assert.deepEqual(executed[0].params.slice(0, 3), ["Østre Å Æra", "ostre-a-aera", null]);
  assert.match(executed[0].params[3], /^OST-K[0-9A-F]{4}$/);
  assert.equal(club.id, "90071992547409931");
});

test("club repository kiosk pairing lookup uses only the runtime prefix and preserves exact ids", async () => {
  const queries = [];
  const db = {
    async query(sql, params) {
      queries.push({ sql, params });
      return [{
        id: "90071992547409939",
        name: "Blindleia Dartklubb",
        slug: "blindleia-dartklubb",
        logo_url: null,
        kiosk_pairing_code: "BDK-1234",
        created_at: "2026-09-16 10:00:00",
        updated_at: "2026-09-16 10:00:00",
      }];
    },
  };
  const sessions = {
    async withConnection(work) { return work(db); },
  };
  const repo = new MySqlClubAdminRepository(sessions, "bd_test_");
  const club = await repo.findByKioskPairingCode(" bdk-1234 ");

  assert.equal(club?.id, "90071992547409939");
  assert.equal(queries.length, 1);
  assert.match(queries[0].sql, /`bd_test_clubs`/);
  assert.doesNotMatch(queries[0].sql, /bd_prod_/);
  assert.deepEqual(queries[0].params, ["BDK-1234"]);
});

test("club match calls repository preserves legacy active queue and TEST-only runtime scope", async () => {
  const queries = [];
  const db = {
    async query(sql, params) {
      queries.push({ sql, params });
      return [{
        id: "90071992547409941",
        tournament_id: "90071992547409942",
        tournament_name: "Mandagsserien",
        kiosk_id: "90071992547409943",
        round_label: "Runde 4",
        bracket_label: null,
        status: "in_progress",
        best_of_legs: "5",
        legs_to_win: "3",
        player_a_id: "90071992547409944",
        player_a_name: "Spiller A",
        player_b_id: "90071992547409945",
        player_b_name: "Spiller B",
        kiosk_code: "BOARD-1",
        kiosk_name: "Skive 1",
        board_number: "1",
      }];
    },
  };
  const sessions = {
    async withConnection(work) { return work(db); },
  };
  const repo = new MySqlClubAdminRepository(sessions, "bd_test_");
  const items = await repo.listMatchCallsByClubId("90071992547409940");

  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0].params, ["90071992547409940"]);
  assert.match(queries[0].sql, /`bd_test_matches`/);
  assert.match(queries[0].sql, /`bd_test_tournaments`/);
  assert.match(queries[0].sql, /`bd_test_players`/);
  assert.match(queries[0].sql, /`bd_test_kiosks`/);
  assert.doesNotMatch(queries[0].sql, /bd_prod_/);
  assert.match(queries[0].sql, /m\.status IN \('pending','assigned','in_progress'\)/);
  assert.match(queries[0].sql, /FIELD\(m\.status,'in_progress','assigned','pending'\)/);
  assert.equal(items[0].id, "90071992547409941");
  assert.equal(items[0].tournament_id, "90071992547409942");
  assert.equal(items[0].kiosk_id, "90071992547409943");
  assert.equal(items[0].player_a_id, "90071992547409944");
  assert.equal(items[0].player_b_id, "90071992547409945");
  assert.equal(items[0].best_of_legs, 5);
  assert.equal(items[0].board_number, 1);
});

test("club repository rejects missing name before database access", async () => {
  const sessions = {
    async withTransaction() { throw new Error("validation must happen before DB access"); },
    async withConnection() { throw new Error("validation must happen before DB access"); },
  };
  const repo = new MySqlClubAdminRepository(sessions, "bd_test_");
  await assert.rejects(
    repo.create({ name: "  " }),
    (error) => error?.code === "club_name_required" && error?.statusCode === 422 && error?.message === "Club name is required.",
  );
});

test("TEST-local player create preserves club-admin scope and exact ids", async () => {
  const { router, identityRepository, playerCreates } = routerFixture({ role: "club_admin" });
  const result = await router.handle(
    "POST",
    "/v1/clubs/42/players",
    request({ display_name: "Test Spiller", nickname: "Tester" }),
  );

  assert.equal(result?.statusCode, 201);
  assert.equal(result?.payload.player.id, "90071992547409950");
  assert.equal(result?.payload.player.club_id, "42");
  assert.deepEqual(identityRepository.touches, [false]);
  assert.deepEqual(playerCreates, [["42", { display_name: "Test Spiller", nickname: "Tester" }]]);

  const denied = routerFixture({ role: "club_admin" });
  denied.identityRepository.findBySessionToken = async (token, touchSession) => {
    denied.identityRepository.touches.push(touchSession);
    if (token !== "club-admin-session") return null;
    return {
      id: "7", email: "admin@example.invalid", display_name: "Admin", role: "club_admin",
      is_active: 1, account_status: "active", contact_phone: null,
      player_id: null, player_display_name: null, player_club_id: null,
      member_id: null, admin_club_ids: "7", global_roles: "",
    };
  };
  await assert.rejects(
    denied.router.handle("POST", "/v1/clubs/42/players", request({ display_name: "Nope" })),
    (error) => error?.code === "club_access_denied" && error?.statusCode === 403,
  );
  assert.deepEqual(denied.playerCreates, []);
});

test("TEST-local player repository writes only runtime player data and rejects identity fields", async () => {
  const queries = [];
  const executes = [];
  const db = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.includes("FROM `bd_test_clubs`") && sql.includes("WHERE id=?")) {
        return [{
          id: "42", name: "Blindleia", slug: "blindleia",
          logo_url: null, kiosk_pairing_code: "BDK-1234",
          created_at: null, updated_at: null,
        }];
      }
      if (sql.includes("FROM `bd_test_players` WHERE id=?")) {
        return [{
          id: "90071992547409950",
          club_id: "42",
          display_name: "Test Spiller",
          first_name: null,
          last_name: null,
          nickname: "Tester",
          avatar_url: null,
          is_active: "1",
          member_id: null,
        }];
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
    async execute(sql, params) {
      executes.push({ sql, params });
      return { affectedRows: 1, insertId: "90071992547409950" };
    },
  };
  const sessions = {
    async withTransaction(work) { return work(db); },
    async withConnection(work) { return work(db); },
  };
  const repo = new MySqlClubAdminRepository(sessions, "bd_test_");
  const player = await repo.createLocalPlayer("42", { display_name: " Test   Spiller ", nickname: "Tester" });

  assert.equal(player.id, "90071992547409950");
  assert.equal(player.club_id, "42");
  assert.equal(executes.length, 1);
  assert.match(executes[0].sql, /INSERT INTO `bd_test_players`/);
  assert.doesNotMatch(executes[0].sql, /user_accounts|member_profiles|bd_prod_/);

  await assert.rejects(
    repo.createLocalPlayer("42", { display_name: "Test Spiller", username: "test@example.invalid", password: "secret123" }),
    (error) => error?.code === "test_identity_fields_not_allowed" && error?.statusCode === 422,
  );
});


test("live profile saves with a canonical local TEST session and changes only the TEST club", async () => {
  let currentProfile = "blindleia";
  const reads = [];
  const writes = [];
  const token = "local-test-session";
  const hash = createHash("sha256").update(token).digest("hex");
  const db = {
    async query(sql, params) {
      reads.push({ sql, params });
      if (sql.includes("INNER JOIN `bd_test_auth_sessions`")) {
        assert.deepEqual(params, [hash]);
        assert.match(sql, /INNER JOIN `bd_test_clubs` lc ON lc.slug = ic.slug/);
        return [{ id: "7", role: "club_admin", admin_club_ids: "42", expires_at: "2099-01-01 00:00:00", session_id: "9" }];
      }
      if (sql.includes("FROM `bd_test_clubs` WHERE id=?")) {
        assert.deepEqual(params, ["42"]);
        return [{ id: "42", name: "Blindleia", slug: "blindleia", live_code: "1234", live_display_profile: currentProfile }];
      }
      throw new Error("Unexpected SQL: " + sql);
    },
    async execute(sql, params) {
      writes.push({ sql, params });
      assert.match(sql, /^UPDATE `bd_test_clubs` SET live_display_profile=\?, updated_at=NOW\(\) WHERE id=\?/);
      assert.equal(params[1], "42");
      currentProfile = params[0];
      return { affectedRows: 1 };
    },
  };
  const sessions = {
    async withConnection(work) { return work(db); },
    async withTransaction(work) { return work(db); },
  };
  const auth = new MySqlIdentityAuthRepository(sessions, "bd_test_", "bd_prod_");
  const repo = new MySqlClubAdminRepository(sessions, "bd_test_");
  const router = new ClubAdminRouter(config(), auth, repo);
  const path = "/v1/clubs/42/live-display-profile";
  for (const profile of ["broadcast-dark", "blindleia", "blindleia"]) {
    const result = await router.handle("PATCH", path, request({ live_display_profile: profile }, "Bearer " + token));
    assert.equal(result.statusCode, 200);
    assert.equal(result.payload.club.live_display_profile, profile);
    assert.equal(result.payload.club.id, "42");
  }
  assert.equal(writes.length, 3);
  assert.ok(writes.every(({sql}) => !sql.includes("bd_prod_") && !sql.includes("auth_sessions")));
  assert.ok(reads.every(({sql}) => !sql.includes("INNER JOIN `bd_prod_auth_sessions`")));
  await assert.rejects(
    router.handle("PATCH", path, request({ live_display_profile: "invalid" }, "Bearer " + token)),
    (error) => error.code === "invalid_live_display_profile" && error.statusCode === 422,
  );
  assert.equal(writes.length, 3);
  await assert.rejects(
    router.handle("PATCH", "/v1/clubs/43/live-display-profile", request({ live_display_profile: "broadcast-dark" }, "Bearer " + token)),
    (error) => error.code === "club_access_denied" && error.statusCode === 403,
  );
  assert.equal(writes.length, 3);
});

test("live profile refuses missing, invalid, non-admin, and readonly sessions before mutation", async () => {
  const path = "/v1/clubs/42/live-display-profile";
  const body = { live_display_profile: "broadcast-dark" };
  for (const [options, authorization, code, status] of [
    [{}, null, "missing_bearer_token", 401],
    [{}, "Bearer invalid", "invalid_session", 401],
    [{ role: "player" }, "Bearer club-admin-session", "admin_required", 403],
    [{ mode: "readonly" }, "Bearer club-admin-session", "backend_v2_read_only", 403],
  ]) {
    const { router } = routerFixture(options);
    await assert.rejects(router.handle("PATCH", path, request(body, authorization)), (error) => error.code === code && error.statusCode === status);
  }
  const cfg = config();
  cfg.environment = "prod";
  cfg.prefixes.runtime = "bd_prod_";
  const auth = identity();
  const router = new ClubAdminRouter(cfg, auth, {});
  const result = await router.handle("PATCH", path, request(body));
  assert.equal(result.statusCode, 404);
  assert.deepEqual(auth.touches, []);
});

test("live profile accepts legacy shared identity sessions read-only and rejects expired sessions", async () => {
  const token = "legacy-session";
  let expires = "2099-01-01 00:00:00";
  let updates = 0;
  const db = {
    async query(sql) {
      if (sql.includes("INNER JOIN `bd_test_auth_sessions`")) return [];
      if (sql.includes("INNER JOIN `bd_prod_auth_sessions`")) {
        return [{ id: "7", role: "super_admin", expires_at: expires, session_id: "9" }];
      }
      throw new Error("Unexpected SQL: " + sql);
    },
    async execute() { throw new Error("Shared sessions must not be touched"); },
  };
  const auth = new MySqlIdentityAuthRepository({ async withConnection(work) { return work(db); } }, "bd_test_", "bd_prod_");
  const router = new ClubAdminRouter(config(), auth, {
    async updateLiveDisplayProfile(id, profile) { updates++; return { id, live_display_profile: profile }; },
  });
  const path = "/v1/clubs/42/live-display-profile";
  const req = () => request({ live_display_profile: "broadcast-dark" }, "Bearer " + token);
  assert.equal((await router.handle("PATCH", path, req())).statusCode, 200);
  expires = "2000-01-01 00:00:00";
  await assert.rejects(router.handle("PATCH", path, req()), (error) => error.code === "invalid_session" && error.statusCode === 401);
  assert.equal(updates, 1);
});
