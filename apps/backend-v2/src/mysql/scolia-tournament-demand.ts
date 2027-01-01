import type { TablePrefix } from "./contracts.js";

// A physical board is reserved only after the tournament has actually started.
// Explicit selection reserves it between matches; assignments cover legacy or
// dynamically moved matches as well. Scheduled/draft/ready never claims a board.
export function activeTournamentBoardSql(prefix: TablePrefix): string {
  return `(EXISTS (
    SELECT 1 FROM \`${prefix}tournament_kiosks\` tk
      INNER JOIN \`${prefix}tournaments\` t ON t.id=tk.tournament_id
    WHERE tk.kiosk_id=k.id AND t.club_id=k.club_id AND t.status='in_progress'
  ) OR EXISTS (
    SELECT 1 FROM \`${prefix}matches\` m
      INNER JOIN \`${prefix}tournaments\` t ON t.id=m.tournament_id
    WHERE m.kiosk_id=k.id AND t.club_id=k.club_id AND t.status='in_progress'
      AND m.status IN ('assigned','in_progress')
  ))`;
}
