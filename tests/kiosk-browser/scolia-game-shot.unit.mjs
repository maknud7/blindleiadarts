import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  SCOLIA_GAME_SHOT_HOLD_MS,
  gameShotCanRevealResult,
  remainingGameShotHoldMs,
} from "../../apps/platform-v2/src/kiosk/scoliaGameShot.ts";

test("GAME SHOT stays visible for at least three seconds AND until canonical confirmation", () => {
  assert.equal(SCOLIA_GAME_SHOT_HOLD_MS, 3000);
  assert.equal(remainingGameShotHoldMs(10000, 11000), 2000);
  assert.equal(remainingGameShotHoldMs(10000, 13000), 0);
  assert.equal(remainingGameShotHoldMs(10000, 16000), 0);
  assert.equal(gameShotCanRevealResult({takeoutSeen:false, canonicalConfirmed:true, holdElapsed:true}), false);
  assert.equal(gameShotCanRevealResult({takeoutSeen:true, canonicalConfirmed:false, holdElapsed:true}), false);
  assert.equal(gameShotCanRevealResult({takeoutSeen:true, canonicalConfirmed:true, holdElapsed:false}), false);
  assert.equal(gameShotCanRevealResult({takeoutSeen:true, canonicalConfirmed:true, holdElapsed:true}), true);
});

test("Scolia board input retains per-board sequence for all types before durable spool", () => {
  const source = readFileSync("apps/scolia-bridge/server-router.js", "utf8");
  const input = source.slice(source.indexOf("async onMessage(data)"), source.indexOf("async onClose(", source.indexOf("async onMessage(data)")));
  assert.match(input, /void targetApi\(this\.config\.target_api_base/);
  assert.doesNotMatch(input, /await targetApi\(this\.config\.target_api_base/);
  assert.match(input, /await spool\(/);
  assert.match(source, /bridge_sequence: bridgeSequence/);
  assert.match(source, /\.filter\(\(name\) => name\.endsWith\("\.json"\)\)\.sort\(\)/);
});

test("finishing dart announces GAME SHOT while takeout and server decide canonical progress", () => {
  const source = readFileSync("apps/platform-v2/src/kiosk/KioskWorkspace.tsx", "utf8");
  assert.match(source, /preview\?\.state === "checkout"/);
  assert.match(source, /wasCheckout/);
  assert.match(source, /setGameShot\(previous =>/);
  assert.match(source, /scoliaSnapshotMatches\(data, pending\[i\]!\.snapshot\)/);
  assert.match(source, /canonicalConfirmed: true/);
  assert.match(source, /gameShotCanRevealResult\(gameShot\)/);
  assert.match(source, /onUndo=\{gameShot\?\.matchId === completion\.matchId/);
  assert.match(source, /Korriger|Angre Game Shot|Angre siste pil/);
});
