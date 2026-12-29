import type { DbId, EvaluatedVisit, VisitInput } from "./scoring.js";

export type ScoringSource = "manual" | "scolia" | "import" | "api";

export interface StartMatchCommand {
  kiosk_id: DbId;
  source: ScoringSource;
  starting_player_id?: DbId;
  expected_match_id?: DbId;
}

export interface RecordVisitCommand {
  kiosk_id: DbId;
  source: ScoringSource;
  payload: VisitInput;
  expected_match_id?: DbId;
}

export interface CorrectVisitCommand {
  kiosk_id: DbId;
  match_id: DbId;
  visit_id: DbId;
  expected_latest_visit_id: DbId;
  expected_score: number;
  score: number;
}
export interface CorrectVisitResult { readonly kind: "corrected"; readonly match_id: DbId }

export interface UndoVisitCommand {
  kiosk_id: DbId;
  source: ScoringSource;
  /** Guard against undoing another match after the kiosk has advanced. */
  expected_match_id?: DbId;
}

export type StartMatchResult =
  | { readonly kind: "no_match" }
  | { readonly kind: "started"; readonly match_id: DbId; readonly leg_id: DbId };

/** Confirmed score for the same open leg; not a full tournament snapshot. */
export interface LiveScorePatch {
  readonly match_id: DbId;
  readonly leg_id: DbId;
  readonly visit_id: DbId;
  readonly previous_visit_id: DbId | null;
  readonly player_a_id: DbId;
  readonly player_b_id: DbId;
  readonly remaining_a: number;
  readonly remaining_b: number;
  readonly current_player_id: DbId;
}

export interface LiveScoreDelivery {
  readonly score: LiveScorePatch;
  readonly club_id: DbId;
  readonly kiosk_code: string;
}

export type RecordVisitResult =
  | { readonly kind: "duplicate" }
  | {
      readonly kind: "recorded";
      readonly match_id: DbId;
      readonly leg_id: DbId;
      readonly player_id: DbId;
      readonly evaluation: EvaluatedVisit;
      readonly match_completed: boolean;
      readonly projections_queued?: boolean;
      readonly live_score?: LiveScoreDelivery;
    };

export type UndoVisitResult =
  | { readonly kind: "no_visit" }
  | {
      readonly kind: "undone";
      readonly match_id: DbId;
      readonly leg_id: DbId;
      readonly visit_id: DbId;
    };

/**
 * Source-agnostic mutation boundary matching today's CanonicalScoringService.
 * Adapters normalize input before calling this port; ELO, playoff reconciliation,
 * projections and realtime refresh stay behind the canonical scoring boundary.
 */
export interface CanonicalScoringPort {
  startMatch(command: StartMatchCommand): Promise<StartMatchResult> | StartMatchResult;
  recordVisit(command: RecordVisitCommand): Promise<RecordVisitResult> | RecordVisitResult;
  undoLastVisit(command: UndoVisitCommand): Promise<UndoVisitResult> | UndoVisitResult;
  correctVisit?(command: CorrectVisitCommand): Promise<CorrectVisitResult> | CorrectVisitResult;
}

