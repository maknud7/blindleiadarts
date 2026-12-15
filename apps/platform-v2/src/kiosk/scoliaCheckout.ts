// Display-only double-out advice. It never submits or changes a visit.
export type CheckoutDart = { multiplier?: string; m?: string; value?: number | string; v?: number | string };
type Target = { label: string; points: number; double: boolean; setupCost: number; finishCost: number };

const doubles: Target[] = Array.from({ length: 20 }, (_, i) => {
  const n = i + 1;
  // Prefer familiar doubles and those leaving an even double after a single.
  const preferred = [16, 20, 12, 10, 8, 18, 4, 6, 14, 2];
  const rank = preferred.indexOf(n);
  return { label: "D" + n, points: n * 2, double: true, setupCost: 180 - n, finishCost: rank < 0 ? 20 + (20 - n) : rank };
});
const bull: Target = { label: "BULL", points: 50, double: true, setupCost: 150, finishCost: 65 };
const finishTargets = [...doubles, bull];
const setupTargets: Target[] = [
  ...Array.from({ length: 20 }, (_, i) => ({ label: "T" + (20 - i), points: 3 * (20 - i), double: false, setupCost: 25 + i, finishCost: 0 })),
  ...Array.from({ length: 20 }, (_, i) => ({ label: "S" + (20 - i), points: 20 - i, double: false, setupCost: i, finishCost: 0 })),
  { label: "25", points: 25, double: false, setupCost: 90, finishCost: 0 },
  ...finishTargets,
];

function pointsOf(dart: CheckoutDart): { points: number; double: boolean } | null {
  const m = String(dart.multiplier ?? dart.m ?? "").toUpperCase();
  const raw = dart.value ?? dart.v;
  if (!["S", "D", "T"].includes(m) || raw == null) return null;
  if (String(raw).toUpperCase() === "BULL") {
    return m === "T" ? null : { points: m === "D" ? 50 : 25, double: m === "D" };
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 20 || (n === 0 && m !== "S")) return null;
  return { points: n * (m === "T" ? 3 : m === "D" ? 2 : 1), double: m === "D" };
}

// Return no route after bust/checkout, after three darts, or for malformed input.
// The snapshot score is before the buffered visit; never subtract lastVisit.
export function checkoutAfterDarts(start: number, darts: readonly CheckoutDart[], favorite?: string | number | null): string[] {
  if (!Number.isInteger(start) || start < 2 || darts.length >= 3) return [];
  let rest = start;
  for (const dart of darts) {
    const target = pointsOf(dart);
    if (!target) return [];
    rest -= target.points;
    if (rest < 2) return []; // Includes bust, invalid double-out and completed leg.
  }
  return checkoutRoute(rest, 3 - darts.length, favorite);
}

export function checkoutRoute(rest: number, dartsLeft: number, favorite?: string | number | null): string[] {
  if (!Number.isInteger(rest) || rest < 2 || rest > 170 || !Number.isInteger(dartsLeft) || dartsLeft < 1 || dartsLeft > 3) return [];
  const normalized = String(favorite ?? "").trim().toUpperCase();
  const preferred = /^(D)?([1-9]|1[0-9]|20)$/.test(normalized) ? "D" + normalized.replace(/^D/, "") : normalized === "BULL" || normalized === "D25" || normalized === "25" ? "BULL" : "";
  // A straight ordinary double is always the natural first choice.
  const directDouble = doubles.find(t => t.points === rest);
  if (directDouble) return [directDouble.label];
  let best: Target[] = [];
  let bestCost = Infinity;
  function consider(route: Target[]) {
    const finish = route[route.length - 1]!;
    // Prefer short routes, with room for one extra dart to leave a favorite
    // via ordinary singles/triples. Avoid setup doubles and unnecessary bull.
    const cost = route.length * 100 + route.slice(0, -1).reduce((sum, t) => sum + t.setupCost, 0)
      + finish.finishCost * 2 - (finish.label === preferred ? 130 : 0);
    if (cost < bestCost) { best = route; bestCost = cost; }
  }
  function search(remaining: number, path: Target[], slots: number) {
    for (const finish of finishTargets) {
      if (finish.points === remaining) consider([...path, finish]);
    }
    if (slots <= 1) return;
    for (const setup of setupTargets) {
      const next = remaining - setup.points;
      if (next < 2 || next > (slots - 2) * 60 + 50) continue;
      search(next, [...path, setup], slots - 1);
    }
  }
  search(rest, [], dartsLeft);
  return best.map(t => t.label);
}
