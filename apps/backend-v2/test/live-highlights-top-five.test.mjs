import assert from "node:assert/strict";
import { test } from "node:test";
import { MySqlPlayerLiveReadRepository } from "../dist/mysql/player-live-read-repository.js";

test("live highlights return five individual completed match averages and keep aggregate standings", async () => {
  const performanceRows = [
    { player_id: 1, display_name: "A", match_id: 11, three_dart_average: 85.2, darts_thrown: 18 },
    { player_id: 2, display_name: "B", match_id: 12, three_dart_average: 78.5, darts_thrown: 21 },
    { player_id: 1, display_name: "A", match_id: 13, three_dart_average: 77, darts_thrown: 21 },
    { player_id: 3, display_name: "C", match_id: 14, three_dart_average: 75, darts_thrown: 24 },
    { player_id: 4, display_name: "D", match_id: 15, three_dart_average: 70, darts_thrown: 24 },
  ];
  const calls = [];
  const answers = [
    [{ id: 42, name: "Cup", status: "in_progress" }],
    [{ player_id: 1, display_name: "A", played: 2, wins: 2, draws: 0, losses: 0, legs_won: 2, legs_lost: 0, three_dart_average: 80.78 }],
    Array.from({ length: 5 }, (_, i) => ({score: 180 - i})),
    Array.from({ length: 5 }, (_, i) => ({checkout: 100 - i})),
    performanceRows,
  ];
  const db = { async query(sql, params) {
    calls.push({ sql, params });
    return answers[calls.length - 1];
  }};
  const repo = new MySqlPlayerLiveReadRepository({ withConnection: fn => fn(db) }, "test_");
  const result = await repo.liveHighlights("42");
  assert.equal(calls.length, 5);
  assert.deepEqual(calls.map(({params}) => params), [["42"], ["42", "42"], ["42"], ["42"], ["42"]]);
  assert.match(calls[1].sql, /SUM\(ms\.average/);
  assert.equal(result.standings[0].three_dart_average, 80.78);
  for (const {sql} of calls.slice(2)) assert.match(sql, /LIMIT 5\b/);
  assert.match(calls[4].sql, /ROUND\(ms\.average,2\)/);
  assert.match(calls[4].sql, /m\.id AS match_id/);
  assert.match(calls[4].sql, /m\.status='completed'/);
  assert.doesNotMatch(calls[4].sql, /GROUP BY|SUM\(|AVG\(/i);
  assert.deepEqual(result.top_three_dart_averages, performanceRows);
  assert.equal(result.top_visits.length, 5);
  assert.equal(result.top_checkouts.length, 5);
});
