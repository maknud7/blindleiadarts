import test from "node:test";
import assert from "node:assert/strict";
import { scoliaCheckoutSuggestion } from "../../apps/platform-v2/src/kiosk/scoliaCheckout.ts";

function points(label) {
  if (label === "BULL") return 50;
  if (label.startsWith("D")) return 2 * Number(label.slice(1));
  if (label.startsWith("T")) return 3 * Number(label.slice(1));
  return Number(label);
}
const finish = new Set([50, ...Array.from({length:20}, (_, i) => 2 * (i + 1))]);
const setup = new Set([25, 50, ...Array.from({length:20}, (_, i) => [i+1, 2*(i+1), 3*(i+1)]).flat()]);
function canFinish(score, darts) {
  if (finish.has(score)) return true;
  if (darts <= 1) return false;
  return [...setup].some(value => canFinish(score - value, darts - 1));
}
test("standard checkout suggestions are complete, never invent a finish, and respect remaining darts", () => {
  for (let score = 1; score <= 180; score++) {
    for (let used = 0; used < 3; used++) {
      const result = scoliaCheckoutSuggestion(score, Array(used).fill(0));
      assert.equal(Boolean(result), canFinish(score, 3 - used), `score ${score}, used ${used}`);
      if (result) {
        assert.equal(result.remaining, score);
        assert.ok(result.route.length <= 3 - used);
        assert.equal(result.route.map(points).reduce((a,b) => a+b, 0), score);
        assert.match(result.route.at(-1), /^(D[1-9]|D1[0-9]|D20|BULL)$/);
      }
    }
  }
});
test("route updates after each real dart, hides after bust or full turn", () => {
  assert.deepEqual(scoliaCheckoutSuggestion(160), {remaining:160, route:["T20","T20","D20"]});
  assert.deepEqual(scoliaCheckoutSuggestion(160,[60]), {remaining:100, route:["T20","D20"]});
  assert.deepEqual(scoliaCheckoutSuggestion(160,[60,60]), {remaining:40, route:["D20"]});
  assert.equal(scoliaCheckoutSuggestion(160,[60,60,40]), null);
  assert.deepEqual(scoliaCheckoutSuggestion(170), {remaining:170, route:["T20","T20","BULL"]});
  assert.equal(scoliaCheckoutSuggestion(159), null);
  assert.equal(scoliaCheckoutSuggestion(40,[39]), null);
  assert.equal(scoliaCheckoutSuggestion(40,[60]), null);
  assert.equal(scoliaCheckoutSuggestion(100,[60,1]), null);
  assert.deepEqual(scoliaCheckoutSuggestion(101,[60,1]), {remaining:40, route:["D20"]});
  assert.equal(scoliaCheckoutSuggestion(501), null);
  assert.equal(scoliaCheckoutSuggestion(100,[61]), null);
});
