import type { DbId } from "../contracts/scoring.js";
import type { MySqlSessionProvider, SqlExecutor, TablePrefix } from "./contracts.js";
import { MySqlCanonicalEloLedger } from "./canonical-elo-ledger.js";
import { MySqlTournamentEloProjection } from "./tournament-elo-projection.js";
import { MySqlLinearRankingProjection } from "./linear-ranking-projection.js";
import { MySqlCanonicalPlayoffReconciliation } from "./canonical-playoff-reconciliation.js";
import { withDbPriority } from "./db-priority.js";

const count = (value: unknown): number => Number(value ?? 0);
export function maintenanceDay(now = new Date()): string | null {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? "";
  return Number(get("hour")) >= 4 ? [get("year"), get("month"), get("day")].join("-") : null;
}

/** TEST-only transactional outbox. The worker uses the existing DB admission
 * queue; no separate connection pool. A rollback or restart leaves work pending. */
export class MatchProjectionJobs {
  private ready = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private inFlight: Promise<void> | undefined;
  private running = 0;
  private lastDay: string | null = null;
  constructor(private readonly sessions: MySqlSessionProvider, private readonly prefix: TablePrefix) {
    if (prefix !== "bd_test_") throw new Error("Projection worker is TEST-only");
  }
  private table(name: string): string { return "\x60" + this.prefix + name + "\x60"; }

  async enqueue(sql: SqlExecutor, matchId: DbId): Promise<boolean> {
    if (!this.ready) return false;
    await sql.execute(`INSERT INTO ${this.table("match_projection_jobs")}
      (match_id,tournament_id,next_attempt_at) SELECT id,tournament_id,TIMESTAMPADD(SECOND,10,CURRENT_TIMESTAMP(6))
      FROM ${this.table("matches")} WHERE id=?
      ON DUPLICATE KEY UPDATE revision=revision+1,status='pending',attempts=0,next_attempt_at=VALUES(next_attempt_at),last_error=NULL`, [matchId]);
    return true;
  }
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 15000);
    this.timer.unref();
    this.tick();
  }
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }
  private tick(): void {
    if (this.inFlight) return;
    this.inFlight = withDbPriority("background", async () => {
      try {
        if (!this.ready) {
          await this.sessions.withConnection(async sql => {
            await sql.query(`SELECT match_id FROM ${this.table("match_projection_jobs")} LIMIT 1`);
            await sql.query(`SELECT run_day FROM ${this.table("maintenance_runs")} LIMIT 1`);
          });
          this.ready = true;
        }
        await this.processOne();
        const day = maintenanceDay();
        if (day && day !== this.lastDay) {
          await this.maintenance(day);
          this.lastDay = day;
        }
      } catch (error) {
        console.warn("TEST projection worker:", error instanceof Error ? error.message : String(error));
      }
    }).finally(() => { this.inFlight = undefined; });
  }
  private async processOne(): Promise<void> {
    const candidate = await this.sessions.withConnection(async sql =>
      (await sql.query(`SELECT match_id,revision FROM ${this.table("match_projection_jobs")}
        WHERE status='pending' AND next_attempt_at<=CURRENT_TIMESTAMP(6)
        ORDER BY next_attempt_at,match_id LIMIT 1`))[0]);
    if (!candidate) return;
    const matchId = String(candidate.match_id) as DbId;
    const revision = String(candidate.revision);
    this.running = 1;
    try {
      await this.sessions.withTransaction(async sql => {
        // Same lock order as final scoring: match before job.
        const match = (await sql.query(`SELECT id,status FROM ${this.table("matches")} WHERE id=? FOR UPDATE`, [matchId]))[0];
        const job = (await sql.query(`SELECT revision FROM ${this.table("match_projection_jobs")}
          WHERE match_id=? AND revision=? AND status='pending' AND next_attempt_at<=CURRENT_TIMESTAMP(6) FOR UPDATE`, [matchId,revision]))[0];
        if (!job) return;
        if (match) {
          const bound: MySqlSessionProvider = {
            withConnection: work => work(sql),
            withTransaction: work => work(sql),
          };
          const elo = new MySqlCanonicalEloLedger(bound,this.prefix);
          if (match.status === "completed") {
            // Repair an interrupted post-commit advancement, using canonical state.
            await new MySqlCanonicalPlayoffReconciliation(bound,this.prefix).afterMutation(matchId,false);
            await elo.applyCompletedMatch(matchId);
          } else {
            await elo.revertMatch(matchId);
          }
          await new MySqlTournamentEloProjection(bound,this.prefix).syncTournamentElo(matchId);
          await new MySqlLinearRankingProjection(bound,this.prefix).reconcileLinearRanking(matchId);
        }
        await sql.execute(`UPDATE ${this.table("match_projection_jobs")} SET status='completed',last_error=NULL WHERE match_id=? AND revision=?`,[matchId,revision]);
      });
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0,255);
      await this.sessions.withTransaction(async sql => {
        await sql.execute(`UPDATE ${this.table("match_projection_jobs")}
          SET status=IF(attempts>=4,'failed','pending'),next_attempt_at=TIMESTAMPADD(SECOND,LEAST(900,15*POW(2,attempts)),CURRENT_TIMESTAMP(6)),attempts=attempts+1,last_error=?
          WHERE match_id=? AND revision=? AND status='pending'`,[message,matchId,revision]);
      });
    } finally { this.running = 0; }
  }

  private async maintenance(day: string): Promise<void> {
    await this.sessions.withTransaction(async sql => {
      const existing = await sql.query(`SELECT run_day FROM ${this.table("maintenance_runs")} WHERE run_day=? FOR UPDATE`,[day]);
      if (existing.length) return;
      // Retry only known failed jobs. Historical anomalies are reported, not rewritten.
      const retry = await sql.execute(`UPDATE ${this.table("match_projection_jobs")} SET status='pending',attempts=0,next_attempt_at=CURRENT_TIMESTAMP(6) WHERE status='failed'`);
      const drift = (await sql.query(`SELECT COUNT(*) AS n FROM ${this.table("elo_match_events")} e
        JOIN ${this.table("matches")} m ON m.id=e.match_id JOIN ${this.table("tournaments")} t ON t.id=m.tournament_id
        WHERE e.status='applied' AND (m.status<>'completed' OR t.elo_enabled<>1 OR NOT(e.winner_player_id <=> m.winner_player_id) OR NOT(e.season_id <=> t.season_id))`))[0];
      const seasonDrift = (await sql.query(`SELECT COUNT(*) AS n FROM ${this.table("season_ranking_events")} e
        JOIN ${this.table("tournaments")} t ON t.id=e.tournament_id WHERE e.status='applied' AND
        (NOT(e.season_id <=> t.season_id) OR t.status<>'completed')`))[0];
      const statsDrift = (await sql.query(`SELECT COUNT(*) AS n FROM ${this.table("matches")} m
        WHERE m.status='completed' AND EXISTS(SELECT 1 FROM ${this.table("visits")} v WHERE v.match_id=m.id)
        AND (NOT EXISTS(SELECT 1 FROM ${this.table("match_statistics")} s WHERE s.match_id=m.id AND s.player_id=m.player_a_id)
          OR NOT EXISTS(SELECT 1 FROM ${this.table("match_statistics")} s WHERE s.match_id=m.id AND s.player_id=m.player_b_id))`))[0];
      await sql.execute(`INSERT INTO ${this.table("maintenance_runs")} (run_day,audit_json) VALUES (?,?)`,[day,JSON.stringify({ retried: retry.affectedRows, elo_drift: count(drift?.n), season_drift:count(seasonDrift?.n), statistics_drift:count(statsDrift?.n) })]);
    });
  }
  async status(): Promise<{ready:boolean;pending:number;running:number;completed:number;failed:number;lastMaintenance:string|null;lastAudit?:Record<string,unknown>|undefined}> {
    const base = {ready:this.ready,pending:0,running:this.running,completed:0,failed:0,lastMaintenance:null as string|null};
    if (!this.ready) return base;
    try {
      return await withDbPriority("background", () => this.sessions.withConnection(async sql => {
        const rows = await sql.query(`SELECT status,COUNT(*) AS n FROM ${this.table("match_projection_jobs")} GROUP BY status`);
        const n = (s: string) => count(rows.find(r => r.status===s)?.n);
        const last = (await sql.query(`SELECT run_day,audit_json FROM ${this.table("maintenance_runs")} ORDER BY run_day DESC LIMIT 1`))[0];
        return {...base,pending:Math.max(0,n("pending")-this.running),completed:n("completed"),failed:n("failed"),lastMaintenance:last ? String(last.run_day).slice(0,10) : null,lastAudit:typeof last?.audit_json==="string"?JSON.parse(last.audit_json):last?.audit_json as Record<string,unknown>|undefined};
      }));
    } catch { return {...base,ready:false}; }
  }
}
