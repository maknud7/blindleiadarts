/** Presentation-only gate: game state is advanced exclusively by canonical scoring. */
export const SCOLIA_GAME_SHOT_HOLD_MS = 3_000;

export type GameShotProgress = {
  takeoutSeen: boolean;
  canonicalConfirmed: boolean;
  holdElapsed: boolean;
};

export function gameShotCanRevealResult(shot: GameShotProgress): boolean {
  return shot.takeoutSeen && shot.canonicalConfirmed && shot.holdElapsed;
}

export function remainingGameShotHoldMs(startedAt: number, now: number): number {
  return Math.max(0, SCOLIA_GAME_SHOT_HOLD_MS - Math.max(0, now - startedAt));
}
