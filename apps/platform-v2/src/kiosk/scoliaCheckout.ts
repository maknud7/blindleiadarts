/** Read-only checkout suggestions for the active Scolia turn (standard double-out). */
type Target = { label: string; points: number };
const numbers = Array.from({ length: 20 }, (_, i) => 20 - i);
const doubles = [20, 16, 18, 12, 10, 8, 14, 6, 4, 2, 1, 19, 17, 15, 13, 11, 9, 7, 5, 3];
const finishes: Target[] = [
  ...doubles.map(n => ({ label: `D${n}`, points: n * 2 })),
  { label: "BULL", points: 50 },
];
// Prefer a single to the same-scoring treble or double for setup darts.
// Doubles and bull are legal setup darts, but not the preferred route.
const setups: Target[] = [
  ...numbers.map(n => ({ label: String(n), points: n })),
  { label: "25", points: 25 },
  ...numbers.map(n => ({ label: `T${n}`, points: n * 3 })),
  ...numbers.map(n => ({ label: `D${n}`, points: n * 2 })),
  { label: "BULL", points: 50 },
];
const bestSetup = new Map<number, Target>();
for (const target of setups) if (!bestSetup.has(target.points)) bestSetup.set(target.points, target);
function setupDifficulty(target: Target): number {
  return target.label.startsWith("D") || target.label === "BULL" ? 2 : target.label.startsWith("T") ? 1 : 0;
}

type Candidate = { targets: Target[]; rank: number[] };
function compare(a: Candidate, b: Candidate) {
  for (let i = 0; i < a.rank.length; i++) {
    const diff = a.rank[i]! - b.rank[i]!;
    if (diff) return diff;
  }
  return 0;
}
function suggestionFor(score: number, maxDarts: number): string[] | null {
  // Shortest valid route first. Within the same dart count, favor a normal
  // double, fewer difficult setup targets and familiar finishing doubles.
  const candidates: Candidate[] = [];
  const add = (prefix: Target[], finish: Target, finishIndex: number) => {
    candidates.push({ targets: [...prefix, finish], rank: [
      prefix.length, finish.label === "BULL" ? 1 : 0,
      prefix.reduce((sum, target) => sum + setupDifficulty(target), 0),
      finishIndex, -(prefix[0]?.points ?? 0),
    ] });
  };
  finishes.forEach((finish, index) => {
    const setupScore = score - finish.points;
    if (setupScore === 0) add([], finish, index);
    if (maxDarts >= 2) {
      const first = bestSetup.get(setupScore);
      if (first) add([first], finish, index);
    }
    if (maxDarts >= 3) {
      for (const first of bestSetup.values()) {
        const second = bestSetup.get(setupScore - first.points);
        if (second) add([first, second], finish, index);
      }
    }
  });
  candidates.sort(compare);
  return candidates[0]?.targets.map(target => target.label) ?? null;
}
// Lazy cache: a manual-only kiosk does no checkout search at startup.
const routes = new Map<string, string[] | null>();

export function scoliaCheckoutSuggestion(startRemaining: number, thrownScores: readonly number[] = []): { remaining: number; route: string[] } | null {
  if (!Number.isInteger(startRemaining) || startRemaining < 2 || thrownScores.length >= 3) return null;
  if (thrownScores.some(score => !Number.isInteger(score) || score < 0 || score > 60)) return null;
  const remaining = startRemaining - thrownScores.reduce((sum, score) => sum + score, 0);
  if (remaining < 2 || remaining > 170) return null;
  const dartsLeft = 3 - thrownScores.length;
  const key = `${remaining}:${dartsLeft}`;
  if (!routes.has(key)) routes.set(key, suggestionFor(remaining, dartsLeft));
  const route = routes.get(key);
  return route ? { remaining, route } : null;
}
