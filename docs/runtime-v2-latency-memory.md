# Runtime latency, fairness, streaming and private memory

Work performed on `main` at baseline `aa4ad95`. No runtime feature flags were changed. No production services or databases were accessed, and the migration has not been applied outside the PGlite test harness.

## Changes

- Timing events contain fixed stage names, elapsed milliseconds and success status only, capped at 256 per run. Stages cover queue pickup, claim, service setup, membership/entitlement, context, capabilities, retrieval, admission, model attempts, tool attempts and final persistence. Model timings are written in the existing fenced accounting transaction so instrumentation does not add a new dispatch/recovery boundary. Terminal persistence includes publication work within its transaction; commit/network time is excluded.
- The chat worker runs up to four turns concurrently, one per organization, with a separate lease and heartbeat for each. Candidate selection interleaves organizations before applying the 64-job limit; the worker rotates organizations when choosing available slots.
- Membership and entitlement checks share a one-second per-turn cache; account inventory shares a one-second per-turn cache. Dispatch invalidates both and performs fresh checks. Failures evict cached entries. Permission checks, pinned schema validation, approvals and lease fencing remain at dispatch.
- Tool metadata uses a bounded, 30-second cache keyed by organization, user, agent, auth configuration and toolkit. Failed loads are evicted. Greeting setup uses the persisted inventory and defers external discovery until application work needs it. Discovery across accounts runs in waves of at most four. Exact tool validation at dispatch bypasses the metadata cache. Capability summaries expire after 30 seconds and invalidate immediately when their grant fingerprint changes. The existing PostgreSQL connection pool remains shared; the service database client is reused across turns.
- Claimed runs publish activity immediately. Supported model endpoints stream conversational text into bounded, fenced chat deltas. Structured decisions, memory extraction and operation arguments are withheld. Final publication appends the remaining suffix and preserves the full answer in history. Endpoints configured without streaming continue to use their existing response mode; policy files were not changed.
- Memory extraction selects up to eight of at most 64 deterministic clauses. Stored text comes from the original message, up to 256 characters per fact. Both an empty/invalid selection and malformed structured output receive at most one automatic retry. Existing private ownership, deletion and 90-day expiration remain in place.

## Local before/after timings

Twenty greeting and twenty single-read samples per variant, using PGlite and the runtime controller with a fake gateway: 450 ms to the first model chunk, 1,800 ms total per model call, and a 250 ms fake read. Timing starts before enqueue and ends after the in-process HTTP stream is consumed. First token means the consumer received a nonempty delta, rather than the gateway callback firing.

The before variant used the controller from `aa4ad95` with the same local harness, fake gateway and stream consumer. Shared database/gateway instrumentation was retained for comparability. Temporary baseline files were removed afterward.

| p95 metric | Before | After | Target |
| --- | ---: | ---: | ---: |
| Greeting total | 2,157 ms | 2,183 ms | <3,000 ms |
| Greeting first visible token | 2,157 ms | 867 ms | <1,500 ms |
| T1 single-read total | 4,257 ms | 4,261 ms | <10,000 ms |

These are controller and in-process stream measurements. They exclude `liveServices` setup, worker polling and real network transit. They demonstrate earlier token delivery; they do not demonstrate lower total model time or establish an after measurement for the reported live 7?51 second startup delay. The live observations supplied with the task remain the only production baseline. The new stage report is intended to measure those startup stages without logging content when the migration/code is later deployed through the normal process.

Run the benchmark in PowerShell:

```powershell
$env:RUNTIME_LATENCY_BENCH = '1'
node --import tsx --test --test-name-pattern='Fake gateway latency benchmark' tests/runtime/alex-golden.test.ts
Remove-Item Env:RUNTIME_LATENCY_BENCH
```

For recent stage totals, use a read-only reporting connection in `RUNTIME_REPORT_DATABASE_URL`, then:

```powershell
npx tsx scripts/runtime-timings.ts 20
```

The limit must be 1?100. Output contains identifiers and timing metadata only. Nested spans overlap, so summing all stage totals is not wall-clock latency. No reporting connection was used during this work.

## Validation

- `npm run typecheck` ? exit 0.
- `npm run build` ? exit 0; webpack compilation and all 31 static pages completed.
- `npm run test:runtime` ? exit 0; 150 tests, 149 passed, 1 skipped (the opt-in latency benchmark), 0 failed; 187,613 ms.
- With `RUNTIME_LATENCY_BENCH=1`, `node --import tsx --test --test-name-pattern='Fake gateway latency benchmark' tests/runtime/alex-golden.test.ts` ? exit 0; all three p95 targets passed. The equivalent temporary baseline-controller run also exited 0.
- `git diff --cached --check` ? passed.

Unit and runtime tests use local fakes and PGlite; local Supabase RLS integration tests and production verification were not performed. An earlier focused run hit a Node WebAssembly native crash; the subsequent focused rerun and final full suite completed successfully.

Apply `supabase/migrations/202612160001_runtime_v2_latency.sql` through the normal migration process before starting the updated workers. This migration supplies fair candidate selection and final streaming suffix publication; it changes no feature flag values.
