import type { DbId } from "../contracts/scoring.js";
import type { MySqlSessionProvider, SqlExecutor, TablePrefix } from "./contracts.js";
import { MySqlCanonicalEloLedger } from "./canonical-elo-ledger.js";
import { MySqlTournamentEloProjection } from "./tournament-elo-projection.js";
import { MySqlLinearRankingProjection } from "./linear-ranking-projection.js";
import { withDbPriority } from "./db-priority.js";

const count = (value: unknown): number => Number(value ?? 0);
export function maintenanceDay(now = new Date()): string | null {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? "";
  return Number(get("hour")) >= 4 ? [get("year"), get("month"), get("day")].join("-") : null;
}

export type TournamentProjectionState = "waiting_for_finish" | "not_scheduled" | "pending" | "running" | "retrying" | "completed" | "failed" | "blocked";
export interface TournamentProjectionStatus {
  tournament_id: string;
  club_id: string;
  tournament_status: string;
  elo_enabled: boolean;
  state: TournamentProjectionState;
  total: number;
  pending: number;
  completed: number;
  failed: number;
  attempts: number;
  worker_ready: boolean;
  completed_at: string | null;
}

/** Runtime-local transactional outbox. The worker uses the existing DB admission
 * queue; no separate connection pool. A rollback or restart leaves work pending. */
export class MatchProjectionJobs {
  private ready = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private inFlight: Promise<void> | undefined;
  private runningTournamentId: DbId | null = null;
  private lastDay: string | null = null;
  constructor(private readonly sessions: MySqlSessionProvider, private readonly prefix: TablePrefix) {
    if (prefix !== "bd_test_" && prefix !== "bd_prod_") throw new Error("Invalid projection runtime prefix");
  }
  private table(name: string): string { return "\x60" + this.prefix + name + "\x60"; }

  async enqueue(sql: SqlExecutor, matchId: DbId): Promise<boolean> {
    await sql.execute(`INSERT INTO ${this.table("match_projection_jobs")}
      (match_id,tournament_id,next_attempt_at) SELECT id,tournament_id,TIMESTAMPADD(SECOND,10,CURRENT_TIMESTAMP(6))
      FROM ${this.table("matches")} WHERE id=?
      ON DUPLICATE KEY UPDATE revision=revision+1,status='pending',attempts=0,next_attempt_at=VALUES(next_attempt_at),last_error=NULL`, [matchId]);
    return true;
  }
  isReady(): boolean { return this.ready; }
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
        if (await this.scoringActive()) return;
        await this.processOne();
        const day = maintenanceDay();
        if (day && day !== this.lastDay) {
          await this.maintenance(day);
          this.lastDay = day;
        }
      } catch (error) {
        console.warn("Projection worker:", error instanceof Error ? error.message : String(error));
      }
    }).finally(() => { this.inFlight = undefined; });
  }
  private async scoringActive(): Promise<boolean> {
    return this.sessions.withConnection(async sql => (await sql.query(`
      SELECT 1 FROM ${this.table("matches")} m JOIN ${this.table("kiosks")} k ON k.id=m.kiosk_id
      WHERE m.status IN ('assigned','in_progress') AND k.last_seen_at>=DATE_SUB(NOW(),INTERVAL 60 SECOND) LIMIT 1`)).length>0);
  }
  private async processOne(): Promise<void> {
    const candidate = await this.sessions.withConnection(async sql =>
      (await sql.query(`SELECT j.tournament_id FROM ${this.table("match_projection_jobs")} j
        JOIN ${this.table("tournaments")} t ON t.id=j.tournament_id
        WHERE j.status='pending' AND j.next_attempt_at<=CURRENT_TIMESTAMP(6) AND t.status='completed'
          AND COALESCE(t.end_at,t.start_at)<=DATE_SUB(NOW(),INTERVAL 60 SECOND)
        ORDER BY t.start_at,t.id,j.match_id LIMIT 1`))[0]);
    if (!candidate) return;
    const tournamentId = String(candidate.tournament_id) as DbId;
    this.runningTournamentId = tournamentId;
    try {
      await this.sessions.withTransaction(async sql => {
        const bound: MySqlSessionProvider = {withConnection:work=>work(sql),withTransaction:work=>work(sql)};
        const firstMatch = await new MySqlCanonicalEloLedger(bound,this.prefix).reconcileCompletedTournament(tournamentId);
        if (!firstMatch) return;
        await new MySqlTournamentEloProjection(bound,this.prefix).syncTournamentElo(firstMatch);
        await new MySqlLinearRankingProjection(bound,this.prefix).reconcileLinearRanking(firstMatch);
        await sql.execute(`UPDATE ${this.table("match_projection_jobs")} SET status='completed',last_error=NULL WHERE tournament_id=? AND status IN ('pending','failed')`,[tournamentId]);
      });
    } catch (error) {
      const message=(error instanceof Error ? error.message : String(error)).slice(0,255);
      console.warn("Tournament projection retry:",tournamentId,message);
      await this.sessions.withTransaction(async sql=>{
        await sql.execute(`UPDATE ${this.table("match_projection_jobs")}
          SET status='pending',next_attempt_at=TIMESTAMPADD(SECOND,LEAST(900,15*POW(2,LEAST(attempts,6))),CURRENT_TIMESTAMP(6)),attempts=LEAST(attempts+1,255),last_error=?
          WHERE tournament_id=? AND status='pending'`,[message,tournamentId]);
      });
    } finally {this.runningTournamentId=null;}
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
  /** Read-only snapshot scoped to one tournament. Only committed queue rows
   * can prove completion; an empty queue is not evidence of completion. */
  async statusForTournament(tournamentId: string): Promise<TournamentProjectionStatus | null> {
    return withDbPriority("background", () => this.sessions.withConnection(async sql => {
      const row = (await sql.query(`SELECT t.id,t.club_id,t.status AS tournament_status,t.elo_enabled,
          COUNT(j.match_id) AS total,
          COALESCE(SUM(j.status='pending'),0) AS pending,
          COALESCE(SUM(j.status='completed'),0) AS completed,
          COALESCE(SUM(j.status='failed'),0) AS failed,
          COALESCE(SUM(j.status='pending' AND j.last_error IS NOT NULL),0) AS retrying,
          COALESCE(MAX(CASE WHEN j.status='pending' THEN j.attempts END),0) AS attempts,
          FLOOR(UNIX_TIMESTAMP(MAX(CASE WHEN j.status='completed' THEN j.updated_at END))) AS completed_at
        FROM ${this.table("tournaments")} t
        LEFT JOIN ${this.table("match_projection_jobs")} j ON j.tournament_id=t.id
        WHERE t.id=? GROUP BY t.id,t.club_id,t.status,t.elo_enabled`, [tournamentId]))[0];
      if (!row) return null;
      const total=count(row.total), pending=count(row.pending), completed=count(row.completed), failed=count(row.failed);
      const tournamentStatus=String(row.tournament_status);
      let state: TournamentProjectionState;
      if (!["completed","archived"].includes(tournamentStatus)) state="waiting_for_finish";
      else if (total===0) state="not_scheduled";
      else if (pending===0 && failed===0 && completed===total) state="completed";
      else if (failed>0) state="failed";
      else if (tournamentStatus==="archived") state="blocked";
      else if (this.runningTournamentId===tournamentId && pending>0) state="running";
      else if (count(row.retrying)>0) state="retrying";
      else state="pending";
      return {
        tournament_id:String(row.id), club_id:String(row.club_id), tournament_status:tournamentStatus,
        elo_enabled:count(row.elo_enabled)===1, state, total, pending, completed, failed,
        attempts:count(row.attempts), worker_ready:this.ready,
        completed_at:state==="completed" && row.completed_at!=null ? new Date(count(row.completed_at)*1000).toISOString() : null,
      };
    }));
  }

  async status(): Promise<{ready:boolean;pending:number;running:number;completed:number;failed:number;lastMaintenance:string|null;lastAudit?:Record<string,unknown>|undefined}> {
    const base = {ready:this.ready,pending:0,running:this.runningTournamentId===null?0:1,completed:0,failed:0,lastMaintenance:null as string|null};
    if (!this.ready) return base;
    try {
      return await withDbPriority("background", () => this.sessions.withConnection(async sql => {
        const rows = await sql.query(`SELECT status,COUNT(*) AS n FROM ${this.table("match_projection_jobs")} GROUP BY status`);
        const n = (s: string) => count(rows.find(r => r.status===s)?.n);
        const last = (await sql.query(`SELECT run_day,audit_json FROM ${this.table("maintenance_runs")} ORDER BY run_day DESC LIMIT 1`))[0];
        return {...base,pending:Math.max(0,n("pending")-base.running),completed:n("completed"),failed:n("failed"),lastMaintenance:last ? String(last.run_day).slice(0,10) : null,lastAudit:typeof last?.audit_json==="string"?JSON.parse(last.audit_json):last?.audit_json as Record<string,unknown>|undefined};
      }));
    } catch { return {...base,ready:false}; }
  }
}


