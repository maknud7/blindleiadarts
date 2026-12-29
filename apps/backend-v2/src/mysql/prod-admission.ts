import { setTimeout as sleep } from "node:timers/promises";

export class ProdAdmissionUnavailable extends Error {
  constructor() {
    super("PROD database admission is busy or unavailable.");
    this.name = "ProdAdmissionUnavailable";
  }
}

/** TEST-only, fail closed. No extra MySQL connection, no PROD dependency on TEST.
 * A point-in-time pressure signal, not a distributed lock or global priority queue.
 * Check again for each new unit of work; never interrupt or replay active SQL.
 */
export async function waitForProdIdle(
  url: string,
  timeoutMs = 3000,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
    try {
      const response = await fetcher(url, {
        method: "GET",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(Math.min(remaining, 800)),
      });
      if (response.ok) {
        const status = await response.json() as { version?: unknown; environment?: unknown; allow_test?: unknown } | null;
        if (performance.now() < deadline && status?.version === 1 && status.environment === "prod" && status.allow_test === true) return;
      } else {
        await response.body?.cancel();
      }
    } catch {
      // An unavailable, old or malformed PROD endpoint never authorizes TEST SQL.
    }
    const remainingAfterProbe = deadline - performance.now();
    if (remainingAfterProbe > 0) await sleep(Math.min(150, remainingAfterProbe));
  }
  throw new ProdAdmissionUnavailable();
}

