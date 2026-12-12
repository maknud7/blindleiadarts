# Database capacity isolation (PROD first)

This change protects production capacity without introducing a network coordinator into the scoring path.

| Consumer | Default simultaneous connections |
| --- | ---: |
| PROD PHP | 6 |
| PROD Node | 1 |
| TEST PHP | 1 |
| TEST Node | 1 |
| Total application budget | 9 |

If the hosting account has ten connections available, this leaves one for controlled maintenance. Verify the actual account limit and other consumers before rollout. Never run a saturation probe against production or a shared database during a live event. PHP limits are local to the web host; Node limits are local to each service instance. Keep one instance per service. The PHP deployment defaults are not database-enforced quotas; verify there are no overriding settings, direct DB scripts or other consumers. Hosted Node TEST defaults to a shorter idle connection lifetime (1s instead of 15s); explicit environment overrides still apply.

All SQL operations enter through the respective connection providers, before a connection/transaction is started. PROD PHP waiting requests block fresh TEST PHP admission on the same filesystem and connection identity. Existing work finishes without cancellation. Node retains operation-class ordering and bounded aging inside each service. TEST cannot borrow reserved PROD slots under the configured application budget.

## Boundary

This is capacity isolation and local PROD-first admission, not a distributed priority queue or a MySQL scheduler guarantee. PHP and Render are separate hosts; row locks, CPU, I/O, direct connections and shared identity/hardware data can still contend. A strict cross-host guarantee requires database-enforced separate users/quotas or a shared admission proxy, with fail-closed TEST, measured latency and separate maintenance budget. Do not implement MySQL named locks as a pre-connection queue (they consume the resource being protected). Prefer physical database isolation for load testing.

## Rollout

Run PHP gate test and backend tests, deploy TEST first, inspect real connection limits and queue telemetry, and verify read/write operations without saturating the shared DB. Then promote the exact tested release to PROD with the existing backup and release gates; deploy the Node change to both services on exact verified commits. Do not redeploy the old pinned Render branch heads. Check live scoring, queue timeouts, and connection counts; revert to prior verified release if latency or errors regress.
