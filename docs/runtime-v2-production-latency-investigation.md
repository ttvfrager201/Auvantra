# Runtime v2 production latency and recovery investigation

Read `AGENTS.md` and `Auvantra Runtime v2 Architecture and Migration Plan.md` before editing. Changes are on main. Production investigation used SELECT-only Supabase CLI queries after the user reauthenticated. The investigation changed no production schema, flags, billing settings or provider configuration. During the later authorized rollout, the user applied the new migration manually in SQL Editor; the assistant verified the new queue RPC returned HTTP 200 and zero jobs. No live model or application operation was executed.

## What the production evidence proves

For run `4152861b-242e-4543-accd-e165cedbfa53`:

- Claim at 2.879 s; service setup took 4.922 s; context event at 13.875 s.
- There is no recorded stage event for 47.270 s, followed by a second claim at 61.145 s. The persisted attempt is 2. This proves ownership expired/recovery occurred; it does not identify the historical heartbeat exception or prove which connection/lock failed. The old worker discarded those errors.
- The second attempt did another 4.550 s setup and 8.900 s tool retrieval.
- Model reservations were `native/0` at 83.639 s, `conversation` at 97.370 s and `private-memory/0` at 103.386 s. These are three distinct operations, not provider retries. All were observed successfully. No external tool ran.
- Its only response delta was published with done at 108.477 s. Activity frames were earlier; meaningful model text was not streaming.

For run `c57bac7e-7c0c-4e2f-a141-9f6b8a940277`:

- Claim at 3.515 s, setup 6.782 s, context event at 17.235 s, tool retrieval 10.277 s, and terminal partial at 37.766 s.
- There are no model or tool attempt rows. Runtime budget was 120,000 ms, so the observed duration alone is not evidence of that time limit being exhausted.
- The exact terminal guard/reason is unverified. Subsequent metadata-only queries to classify it failed because CLI access again returned an invalid-token error. No prompt or assistant-answer content was retrieved to guess the cause. Budget/eligibility rejection must remain distinct from provider latency; no billing guard was relaxed.

Both runs' organization had 1,458 catalog rows. Its configured Haiku endpoint had `capabilities.stream=false` and `structured=true`. The SSE adapter can tail events, but cannot stream model tokens when the selected provider request is explicitly non-streaming. A current connection snapshot showed no long-running transaction; that snapshot cannot establish or rule out historical contention.

Database event `created_at` uses transaction time, so original event offsets can precede the actual end of a transaction. New buffered samples retain an explicit completion timestamp in their data as well as duration. Nested stage spans overlap and cannot be summed into wall-clock latency.

## Architectural fixes

1. Heartbeats have a separate bounded pool (2 control connections versus 6 work connections), serial renewals, retryable transient failures within the existing 45-second lease, and immediate abort on confirmed lease loss. The 10-second normal cadence and 45-second database lease were not increased. Model and tool signals include lease-loss cancellation. Existing lease owner/attempt fencing and organization capacity locks remain.
2. Database checkout, statement and lock waits are bounded. Transaction-local role and validated UUID subject setup is batched into one round trip; scopes still reset on commit/rollback. Database failures, checkout contention, stages, worker failures, heartbeat failures and provider duration produce structured Railway JSON. Async trace context correlates chat/background database logs to organization/run/worker. Logs exclude exception messages, stacks, SQL, parameters, prompts and provider content.
3. Stage instrumentation no longer checks out a separate connection and locks the run after every stage. Samples are bounded and flushed in existing fenced transactions. This removes instrumentation-induced critical-path transactions and pool contention.
4. Context routing continues directly into reasoning. Its durable routing checkpoint is saved atomically with the first model reservation, preserving recovery without a yield/reload cycle. The already loaded policy is reused when its version matches the durable attempt.
5. Catalog lookup uses indexes instead of nested scans. Catalog hashes/indexes are reused safely; metadata caches are bounded with short TTLs. A slow in-flight cache load stays single-flight, and its TTL starts on successful completion. Ordinary cold conversation setup does not fetch Composio accounts or catalog pages. Application preparation reuses persisted schemas; targeted dispatch still validates current pinned provider schemas, permissions, membership and approvals. Sensitive identifier resolution also refreshes access before reading account metadata.
6. A recalled entity alone no longer routes a conversation into application reasoning. The native conversation control can return its typed answer in the same model call. Ordinary T0 answers make one model attempt rather than silently repairing their response with another generation.
7. Explicit memory extraction and long-history compaction use durable private context jobs after the foreground response. The response acknowledges queuing and does not falsely say memory is already saved. Context jobs use normal leases, the metered gateway, existing plan/credit checks, and only the original request's remaining effective cost and runtime budget. Pending foreground work gets scheduling priority. Memory selection still stores bounded original clauses with one automatic retry and existing private deletion/expiration behavior. Background work respects organization concurrency caps, so its contention with subsequent requests still needs load validation.
8. Streaming coalesces token bursts into one outstanding database write, with bounded buffers/events. Malformed partial JSON parsing has bounded work. Only typed conversational text is emitted; operation arguments and memory extraction are withheld. Final publication keeps the suffix/deduplication contract. HTTP logs distinguish the first nonempty delta from an early activity frame.

## Controlled benchmarks

Ten samples per class, 1,458 catalog entries, PGlite, a 15 ms delay per database operation, 200 ms fake access verification, 250 ms fake account lookup, a fake model with a 450 ms first chunk / 1,800 ms total, and a 250 ms fake application read. Timing includes enqueue, claim, actual live-service initialization through injected fake ports, context, accounting, persistence and consumption of the in-process HTTP stream. It excludes authentication before enqueue, worker polling/queue contention, real network transit and real upstream availability. Application cases enter T1 explicitly so this is not an intent-quality score.

The before variant uses the controller from `8699ce7` with the same laboratory infrastructure and fake ports. Shared adapters are not a full snapshot of the previous deployment. These are local controller comparisons, not a claim that production changed from 108 s to these numbers.

| p95, milliseconds | Before | After | Target | Result |
| --- | ---: | ---: | ---: | --- |
| First meaningful greeting output | 2,591 | 2,168 | <2,000 | Missed |
| Greeting total | 4,377 | 3,930 | <5,000 | Passed locally |
| Memory foreground response | 6,703 | 3,893 | ? | Extraction moved out of foreground |
| Simple application total | 9,882 | 9,369 | <15,000 | Passed locally |

Greeting foreground model calls were exactly one. Memory foreground calls changed from two to one; extraction is subsequently metered on its private context run. The updated laboratory exits nonzero because the first-response target was missed; that failure is intentionally retained.

Reproduce (no deployment env files are loaded):

```powershell
node --conditions=react-server --import tsx tests/runtime/live-services-lab.ts --baseline
node --conditions=react-server --import tsx tests/runtime/live-services-lab.ts
```

The baseline option creates a uniquely named temporary controller from Git and removes it afterward. Run these separately from builds and regression suites to reduce scheduling noise. The laboratory assertion verifies that conversation initialization does not retrieve Composio accounts.

## Validation

- `npm run typecheck`: exit 0.
- `npm run build`: exit 0; all 31 static pages generated.
- `npm run test:runtime`: exit 0; 157 tests, 156 passed, 1 opt-in benchmark skipped, 0 failed; 229,673 ms.
- `npm run test:runtime:golden`: exit 0; 58 tests, 57 passed, 1 opt-in benchmark skipped, 0 failed; 225,825 ms.
- Focused recovery regressions: 5 passed (transient renewal recovery, definitive lease-loss cancellation, no overlapping renewal, slow-cache single flight, token-write coalescing and tenant subject transaction setup/reset).
- Focused conversation/background regressions: 7 passed, including one-call greeting, lookup, deterministic approved writes, deferred compaction, early token publication, entity routing and memory after foreground completion.
- The controlled latency lab's updated variant intentionally fails its <2 s first-output assertion as shown above. Other local targets passed.

Local Supabase RLS integration tests and live provider contracts were not run. PGlite migration/application tests and existing isolation, approval, receipt, billing, crash-recovery and idempotency regressions passed. Historical Railway errors were not available; new logs will be required to attribute the original lease failure precisely.

## Rollout and remaining verification

Apply `supabase/migrations/20261216235733_runtime_v2_worker_recovery_context.sql` before starting the updated workers. It adds the private outbox and a turn compaction marker; it does not change runtime flags. The user subsequently applied it manually in production SQL Editor and reported success. The assistant independently invoked the SELECT-only `rt_context_jobs_pending` RPC through the application API: HTTP 200, zero pending jobs. Supabase CLI migration history could not be repaired because its saved token remained invalid; after reauthentication, mark version `20261216235733` applied before a future CLI migration push.

The production model policy currently declares streaming unsupported. This patch does not override that policy or claim that the configured endpoint supports structured streaming. Validate the endpoint contract and explicitly update its capability policy through the normal operational process before expecting live token streaming. The worker logs `model_stream_unavailable` while it remains disabled.

After rollout, measure real request-to-delta and total times, authentication/admission latency, queue delay, control-pool waits and renewal failures, catalog-cache cold starts, outbox backlog/concurrency, and the precise reason for zero-model partial outcomes. The first-output target remains unmet locally and all production after timings remain unverified. Memory confirmation is appended to conversation history and a private activity event; delivery of that later update to an already-closed client stream was not verified.


## Follow-up: cold application routing

A subsequent report of a clear email-send request receiving ?Please clarify the authorized objective? exposed a regression in the lazy initialization change. A cold service had no account inventory or full catalog in memory, so the deterministic router saw no tools and entered T0. The model then saw a false empty workspace and could ask for clarification.

The correction loads a short-lived, organization-scoped index of toolkit/tool descriptions from the persisted catalog for routing only. It loads no schemas or Composio accounts for a greeting. A matching application request enters T1, then performs the existing account, entitlement and permission preparation before offering native tools. Routing hints never create grants. Inventory data is explicitly `not_loaded` until successful preparation, then marked `loaded`.

The fake email regression traps a T0 clarification, verifies that the clear request instead reaches native Gmail approval, checks zero sends before approval, and confirms exactly one fake send/receipt afterward. A second case verifies that a greeting remains one call without application preparation and that hints cannot authorize an unavailable operation. No real email was sent.

Validation: `npm run typecheck` and `npm run build` passed; `npm run test:runtime` passed 158 of 159 tests, with one opt-in benchmark skipped; `npm run test:runtime:golden` passed 59 of 60, with the same benchmark skipped. The focused cold-routing tests also passed. No additional migration, flags, spending limits or billing changes are included.

The reported budget message is a separate admission guard: settled costs plus outstanding upper-bound reservations plus the next call?s maximum reservation must fit the effective billing-period AI ceiling. Code ceilings are $0.25/free, $0.95/starter, $1.95/pro and $4.95/business; the configured routing policy can impose a lower cap. This can reject a request before actual settled spending reaches the ceiling. Exact live spending/holds were not verified because the Supabase CLI continued rejecting its saved token. Limits and unknown-charge reservations were not cleared or increased.
