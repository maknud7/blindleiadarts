# PROD-first Node database admission

One reusable MySQL connection per hosted Node environment remains the hard runtime limit. No additional SQL connection or pool is introduced. The existing local operation-priority queue remains intact.

PROD exposes a coarse, no-SQL health signal at /health/db-admission. When TEST is configured with BD_BACKEND_V2_PROD_ADMISSION_URL, every new Node read or write unit and transaction waits for that signal after local admission and before acquiring or using the SQL connection. If PROD is busy, offline or on an incompatible release, TEST waits for at most three seconds then returns a retryable 503. No active transaction is canceled or automatically replayed. PROD has no dependency on TEST. PHP limits and routing are unchanged. The idle-close lifecycle also waits for a previous socket to finish closing before opening another.

## Scope and limitations

This is non-preemptive, cross-host backpressure based on a fresh PROD snapshot, not a strict global scheduler. PROD may start work after a TEST permit; separate PHP/direct SQL clients and database row locks, CPU and I/O are outside this signal. Two independently deployed Node processes still may hold one connection each. If the actual provider-wide limit is one, this solution is not sufficient: use a single shared data-access process or physically separate TEST. Verify actual hosting limits and consumers first. No assumed ten-connection budget.

## Release order

Run CI and TEST smoke tests with admission disabled. Deploy the exact verified Node release to PROD first to expose the no-SQL signal; verify the endpoint and live scoring. Then deploy the tested Node release in TEST and set BD_BACKEND_V2_PROD_ADMISSION_URL to the verified PROD HTTPS endpoint. Verify TEST 503 and recovery with a controlled test/mocked pressure source, not a production saturation test. Do not redeploy historical pinned Render branch heads. Roll back TEST by clearing the URL; PROD is unaffected. Check latency, HTTP 503 counts and local queue metrics before any broader change. Keep PHP unchanged pending inventory of direct clients.
