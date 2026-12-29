import type {
  CanonicalScoringPort,
  CorrectVisitCommand,
  CorrectVisitResult,
  RecordVisitCommand,
  RecordVisitResult,
  StartMatchCommand,
  StartMatchResult,
  UndoVisitCommand,
  UndoVisitResult,
} from "../contracts/canonical-scoring.js";
import type { DbId } from "../contracts/scoring.js";
import { withDbPriority } from "../mysql/db-priority.js";
import type { MySqlCanonicalScoringRepository } from "../mysql/canonical-scoring-repository.js";

export interface StartScoringState {
  readonly id: DbId;
  readonly status: "assigned" | "in_progress";
  readonly has_open_leg: boolean;
}

export interface CanonicalScoringStatePort {
  startState(kioskId: DbId): Promise<StartScoringState | null>;
  targetMatchIdForKiosk(kioskId: DbId, includeCompleted: boolean): Promise<DbId | null>;
  matchIsCompleted(matchId: DbId): Promise<boolean>;
}

export interface CanonicalPlayoffPort {
  assertUndoAllowed(kioskId: DbId): Promise<DbId | null>;
  afterMutation(matchId: DbId | null, wasUndo: boolean): Promise<void>;
}

export interface CanonicalEloPort {
  applyCompletedMatch(matchId: DbId): Promise<void>;
  revertMatch(matchId: DbId): Promise<void>;
}

export interface CanonicalTournamentEloPort {
  syncTournamentElo(matchId: DbId | null): Promise<void>;
}

export interface CanonicalRankingPort {
  reconcileLinearRanking(matchId: DbId | null): Promise<void>;
}

export interface CanonicalRealtimePort {
  publishRefresh(input: {
    kiosk_id: DbId;
    match_id: DbId | null;
    source: StartMatchCommand["source"];
    reason: "match_started" | "visit_recorded" | "visit_undone";
  }): Promise<void>;
}

export interface CanonicalScoringRepositoryPort {
  startMatch(command: StartMatchCommand): Promise<StartMatchResult>;
  recordVisit(command: RecordVisitCommand): Promise<RecordVisitResult>;
  undoLastVisit(command: UndoVisitCommand): Promise<UndoVisitResult>;
  correctVisit?(command: CorrectVisitCommand): Promise<CorrectVisitResult>;
}

/**
 * Source-agnostic canonical scoring orchestration.
 *
 * The call order intentionally mirrors PHP CanonicalScoringService. Database
 * mutation stays in the scoring repository; ELO, playoff lifecycle, projections
 * and realtime remain post-mutation side effects behind explicit ports so they
 * can be migrated independently without changing kiosk/Scolia callers.
 */
export class CanonicalScoringService implements CanonicalScoringPort {
  constructor(
    private readonly repository: CanonicalScoringRepositoryPort,
    private readonly state: CanonicalScoringStatePort,
    private readonly playoffs: CanonicalPlayoffPort,
    private readonly elo: CanonicalEloPort,
    private readonly tournamentElo: CanonicalTournamentEloPort,
    private readonly ranking: CanonicalRankingPort,
    private readonly realtime: CanonicalRealtimePort,
    private readonly deferredResults = false,
  ) {}

  private readonly pendingRefresh = new Map<DbId, Parameters<CanonicalRealtimePort["publishRefresh"]>[0]>();
  private refreshing = false;
  private refresh(input: Parameters<CanonicalRealtimePort["publishRefresh"]>[0]): Promise<void> {
    if (!this.deferredResults) return this.realtime.publishRefresh(input);
    this.pendingRefresh.set(input.kiosk_id,input);
    if (!this.refreshing) {
      this.refreshing=true;
      setImmediate(()=>void this.drainRefresh());
    }
    return Promise.resolve();
  }
  private async drainRefresh(): Promise<void> {
    try {
      while (this.pendingRefresh.size) {
        const next=this.pendingRefresh.values().next().value;
        if (!next) break;
        this.pendingRefresh.delete(next.kiosk_id);
        try { await withDbPriority("background",()=>this.realtime.publishRefresh(next)); }
        catch (error) { console.warn("Realtime refresh:",error); }
      }
    } finally { this.refreshing=false; }
  }

  async correctVisit(command:CorrectVisitCommand):Promise<CorrectVisitResult> {
    if (!this.repository.correctVisit) throw new Error("Correction unavailable");
    const result=await this.repository.correctVisit(command);
    await this.refresh({kiosk_id:command.kiosk_id,match_id:result.match_id,source:"manual",reason:"visit_recorded"});
    return result;
  }

  async startMatch(command: StartMatchCommand): Promise<StartMatchResult> {
    const before = await this.state.startState(command.kiosk_id);
    const result = await this.repository.startMatch(command);

    if (before === null || (before.status === "in_progress" && before.has_open_leg)) {
      return result;
    }

    // Starting a known assigned match cannot advance a bracket. The canonical
    // match status is already live; keep result reconciliation on completion.
    if (!this.deferredResults && !command.expected_match_id) await this.playoffs.afterMutation(before.id, false);
    await this.refresh({
      kiosk_id: command.kiosk_id,
      match_id: before.id,
      source: command.source,
      reason: "match_started",
    });
    return result;
  }

  async recordVisit(command: RecordVisitCommand): Promise<RecordVisitResult> {
    if (this.deferredResults) {
      const result=await this.repository.recordVisit(command);
      if (result.kind==="recorded") await this.refresh({kiosk_id:command.kiosk_id,match_id:result.match_id,source:command.source,reason:"visit_recorded"});
      return result;
    }
    const matchId = await this.state.targetMatchIdForKiosk(command.kiosk_id, false);
    const result = await this.repository.recordVisit(command);

    // A newly recorded non-final visit cannot change advancement or season
    // placement. Preserve the legacy reconciliation path for duplicate writes.
    if (result.kind === "recorded" && result.projections_queued) {
      // The durable job was committed atomically with the final visit.
      // Keep advancement synchronous; defer ranking work, not the result.
      await withDbPriority("critical", () => this.playoffs.afterMutation(result.match_id, false));
    } else {
      const needsResultReconciliation = result.kind !== "recorded" || result.match_completed;
      if (needsResultReconciliation && matchId !== null && await withDbPriority("critical", () => this.state.matchIsCompleted(matchId))) {
        // Preserve synchronous durability/retry semantics and the existing order.
        // These are lower-priority DB units, not fire-and-forget jobs.
        await withDbPriority("background", () => this.elo.applyCompletedMatch(matchId));
      }
      if (needsResultReconciliation) await withDbPriority("critical", () => this.playoffs.afterMutation(matchId, false));
      // Keep the tournament-start ELO baseline available before the first result.
      await withDbPriority("background", () => this.tournamentElo.syncTournamentElo(matchId));
      if (needsResultReconciliation) await withDbPriority("background", () => this.ranking.reconcileLinearRanking(matchId));
    }
    await this.refresh({
      kiosk_id: command.kiosk_id,
      match_id: matchId,
      source: command.source,
      reason: "visit_recorded",
    });
    return result;
  }

  async undoLastVisit(command: UndoVisitCommand): Promise<UndoVisitResult> {
    if (this.deferredResults) {
      const result=await this.repository.undoLastVisit(command);
      if (result.kind==="undone") await this.refresh({kiosk_id:command.kiosk_id,match_id:result.match_id,source:command.source,reason:"visit_undone"});
      return result;
    }
    const matchId = await this.playoffs.assertUndoAllowed(command.kiosk_id);
    const result = await this.repository.undoLastVisit(command);

    if (matchId !== null) {
      await this.elo.revertMatch(matchId);
    }

    await this.playoffs.afterMutation(matchId, true);
    await this.tournamentElo.syncTournamentElo(matchId);
    await this.ranking.reconcileLinearRanking(matchId);
    await this.refresh({
      kiosk_id: command.kiosk_id,
      match_id: matchId,
      source: command.source,
      reason: "visit_undone",
    });
    return result;
  }
}

type RepositoryCompatibility = MySqlCanonicalScoringRepository extends CanonicalScoringRepositoryPort ? true : never;
const repositoryCompatibility: RepositoryCompatibility = true;
void repositoryCompatibility;

