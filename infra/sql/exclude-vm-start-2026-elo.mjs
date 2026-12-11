import { MySql2SessionProvider } from "../../apps/backend-v2/dist/mysql/mysql2-session-provider.js";
import { MySqlCanonicalEloLedger } from "../../apps/backend-v2/dist/mysql/canonical-elo-ledger.js";
import { asTablePrefix } from "../../apps/backend-v2/dist/mysql/contracts.js";

if (process.env.ALLOW_PROD_ELO_EXCLUSION !== "27:VM start 2026:3" || process.env.DB_TABLE_PREFIX !== "bd_prod_") throw Error("Wrong scope");
for (const key of ["DB_HOST","DB_NAME","DB_USERNAME","DB_PASSWORD"]) if (!process.env[key]) throw Error("Missing " + key);
const sessions = new MySql2SessionProvider({
  host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306),
  database: process.env.DB_NAME, username: process.env.DB_USERNAME, password: process.env.DB_PASSWORD,
  connectTimeoutMs: 10000, writable: true, connectionReuse: "idle-reuse",
  budget: {maxConcurrentConnections:1, acquireTimeoutMs:5000},
});
const ledger = new MySqlCanonicalEloLedger(sessions, asTablePrefix("bd_prod_"));
if (typeof ledger.rebuildSeason !== "function") throw Error("Expected canonical replay method unavailable");
const lock = async db => {
  const season = await db.query("SELECT id FROM bd_prod_seasons WHERE id=3 FOR UPDATE");
  if (season.length !== 1) throw Error("Missing season 3");
  const rows = await db.query("SELECT id,name,season_id,status,elo_enabled FROM bd_prod_tournaments WHERE id=27 FOR UPDATE");
  const t = rows[0];
  if (!t || String(t.id)!=="27" || t.name!=="VM start 2026" || String(t.season_id)!=="3") throw Error("Unexpected tournament identity");
  return t;
};
const count = async (db,sql) => Number((await db.query(sql))[0].c);
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
try {
  // Commit the exclusion first so new scoring requests stop producing ELO events.
  await sessions.withTransaction(async db => {
    const t = await lock(db);
    const wrong = await count(db,"SELECT COUNT(*) c FROM bd_prod_elo_match_events WHERE tournament_id=27 AND season_id<>3");
    if (wrong) throw Error("Unexpected event season");
    await db.execute("UPDATE bd_prod_tournaments SET elo_enabled=0 WHERE id=27 AND season_id=3 AND name='VM start 2026'");
    console.log(JSON.stringify({tournament:t.name,id:27,season:3,elo_before:Number(t.elo_enabled),elo_after:0}));
  });
  // Give already-admitted completions a chance to finish after the flag changes.
  await pause(5000);
  const reconcile = async () => sessions.withTransaction(async db => {
    const t = await lock(db);
    if (Number(t.elo_enabled)!==0) throw Error("ELO flag changed unexpectedly");
    const otherBefore = await count(db,"SELECT COUNT(*) c FROM bd_prod_elo_match_events WHERE season_id=3 AND tournament_id<>27 AND status='applied'");
    const targetBefore = await count(db,"SELECT COUNT(*) c FROM bd_prod_elo_match_events WHERE season_id=3 AND tournament_id=27 AND status='applied'");
    const completed = await count(db,"SELECT COUNT(*) c FROM bd_prod_matches WHERE tournament_id=27 AND status='completed'");
    const result = await db.execute("UPDATE bd_prod_elo_match_events SET status='reverted',reverted_at=CURRENT_TIMESTAMP(6),updated_at=NOW() WHERE season_id=3 AND tournament_id=27 AND status='applied'");
    // Canonical batched replay uses the same locked transaction and retains event IDs and the reverted audit history.
    if (targetBefore > 0) await ledger.rebuildSeason(db,"3");
    await db.execute("DELETE FROM bd_prod_tournament_elo_snapshots WHERE tournament_id=27");
    const remaining = await count(db,"SELECT COUNT(*) c FROM bd_prod_elo_match_events WHERE tournament_id=27 AND status='applied'");
    const otherAfter = await count(db,"SELECT COUNT(*) c FROM bd_prod_elo_match_events WHERE season_id=3 AND tournament_id<>27 AND status='applied'");
    const stale = await count(db,"SELECT COUNT(*) c FROM bd_prod_ranking_snapshots WHERE tournament_id=27 AND ranking_type='elo' AND JSON_UNQUOTE(JSON_EXTRACT(context_json,'$.source'))='elo_ledger'");
    if (remaining || stale || otherBefore!==otherAfter || result.affectedRows!==targetBefore) throw Error("ELO reconciliation verification failed");
    console.log(JSON.stringify({completed_matches_preserved:completed,events_reverted:targetBefore,other_applied_events:otherAfter,remaining_applied_events:remaining,remaining_elo_ledger_snapshots:stale}));
  });
  await reconcile();
  await pause(5000);
  await reconcile();
  console.log("PROD_ELO_EXCLUSION_OK");
} finally { await sessions.close(); }
