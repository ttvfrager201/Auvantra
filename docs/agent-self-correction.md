# Shared agent self-correction: implementation and verification

This work extends the existing Gemini, Composio, AI Jobs and workflow paths. It adds no second agent engine and changes no customer UI. Existing pending campaign, UI and configuration work in the workspace was retained.

## Three root causes and phases

### 1. Failures lost actionable information and safe retries were inconsistent

Provider errors were flattened into generic messages. Nested HTTP status, permission reasons, Retry-After headers and provider constraints could disappear. Job retries capped delays at five minutes, and repeated-error detection could stop a safe transient read after its second failure. Transient retries also discarded the exact preparation and spent another planning/preparation cycle.

`execution-diagnostic.ts` now inspects nested error envelopes, preserves bounded provider constraints, redacts credentials, distinguishes permissions from expired connections, and honors numeric/date Retry-After and Google retryDelay. `execution-recovery.ts` centralizes bounded retry/repair/stop/uncertain decisions. AI Jobs reuse durable prepared read arguments after the saved cooldown and authorize again at dispatch. Permanent identical failures stop; transient reads have a finite retry budget. Dispatched writes remain uncertain on failure and never replay automatically. Long restrictions are not shortened to fit a polling interval.

Legacy workflows retain their existing retry limits. Their retry schedule no longer shortens a provider delay. Agent workflows can archive a failed preparation/read, clear that preparation and replan on the next lease. The new SQLite recovery history is additive and scoped through its owning workflow run. Fixed sequential workflows retain their saved steps rather than being silently rewritten.

Phase-one focused tests: 31 passed. TypeScript and production build passed.

### 2. Discovery and construction could not adapt enough

Toolkit selection stayed pinned to the first model choice. Top-12 catalog candidates hid alternatives. Preparation saw successful outputs but lacked structured failure context. The schema-repair path caught validation errors but missed malformed JSON and non-object JSON. Fresh schema changes could leave the preparation cache stale. Procedure memory recorded valid shapes but not verified recovery patterns.

Recovery now expands discovery within the job's existing authorized connections, increases the bounded candidate window, deprioritizes failed unsupported capabilities and provides failure context to planning/preparation. It does not search unauthorized accounts or infer permission from a tool description. Shared legacy discovery uses the same live authorized catalog.

`argument-construction.ts` permits one schema-guided repair of generated JSON before approval or dispatch. It enforces nested structures, enums and additional-property constraints without coercion or invented aliases. Explicit saved arguments remain deterministic; an agent can propose a new plan instead. Credential rejection is never repaired around. Read-schema drift evicts stale metadata and allows a new preparation; changed writes still require a fresh review.

Procedure memory validates arguments before promotion, requires a confirmed execution log and immutable version, stores only schema-defined construction shapes and bounded recovery classifications, and disables stale schema/version entries. It remains isolated by organization, user, account, tool and schema. Successful progress clears stale recovery hints so later unrelated actions do not teach false fixes. Recovery annotations are excluded from effect fingerprints, so learning cannot permit duplicate writes. Freshly authorized schema metadata is reused for learning without another provider lookup; authorization itself is never cached as permission.

Chat execution also returns structured redacted diagnostics and invalidates described schemas on drift. Equivalent calls remain memoized, and write reservations remain tombstones.

Phase-two focused tests: 36 passed. TypeScript and production build passed.

### 3. Small model-context limits also discarded source data; completion checks differed

The provider adapter cut receipt arrays at 100 records, which prevented deterministic processing of larger datasets. Legacy execution stopped on any old truncated receipt, preventing bounded read recovery. Jobs and chat had content checks that legacy workflows did not consistently share. Pagination was indexed but not enforced for full-collection claims.

`receipt-data.ts` separates durable receipt storage from model projection. It preserves up to 10,000 records within a cumulative 400 KB data budget, redacts secret fields and explicitly marks partial results. Full provider payloads beyond this budget are not retained; Alex must fetch bounded pages. Gemini sees compact history, recent diagnostics and bounded tool metadata, while deterministic references use the stored data. A synthetic 5,000-row dataset is summed without a Gemini call.

Calculated receipts now retain verified source positions. The verifier can cite a deterministic aggregate together with its actual source receipts; a literal calculation without verified lineage cannot establish completion.

Shared completion guards require transaction content for sales, actual values for sheets, email contents where needed and explicit collection coverage for totals/all-record claims. Supported continuation forms include token/cursor, nested paging, GraphQL pageInfo and OData links. Another query/account or a repeated first page cannot clear a known outstanding cursor. Failed/truncated receipt references cannot silently feed calculations or effects; saved continuation tokens can still drive another read. A complete read of the same source query can replace a truncated attempt.

Legacy agent completions now also use the evidence verifier and validate cited receipt positions. A planner's premature unsupported verdict gets at most one bounded reconsideration when authorized capabilities remain. Genuine permission/connection blockers are never overridden. No successful API call alone establishes completion of the original objective.

## Tests and real verification

Regression fixtures cover Gmail, Sheets, Drive, Monday, GitHub, generic CRM, payment and calendar capabilities. They exercise wrong tools, malformed/nested arguments, enum requirements, schema drift, missing sales evidence, pagination, large deterministic datasets, temporary errors, repeated failures, expired/forbidden connections, multi-app handoffs, approval gating, worker replacement and incomplete completion claims. Existing approval, tenant isolation, interrupted-write and bulk-mail policy tests remain applicable.

Disposable PostgreSQL/PostgREST testing passed 20 job tests and 14 campaign-state tests, with real database persistence and synthetic provider responses. The added test verifies a 30-minute provider cooldown, refusal to run early, worker replacement, reuse of exact read arguments and eventual verified completion. No cloud migrations or live provider mutations were performed. The SQLite recovery table initializes locally with WorkflowStore; AI Jobs use the already-existing diagnostic receipt migration.

All integration operations in these regressions are mocked. No real Gmail, financial, deletion or mass-outreach operation was executed. Gemini was mocked in adapter/argument tests; real model routing, quotas, usage metering and workspace limits were preserved. Bulk cold outreach remains disabled.

## Measurements

Run `npx tsx scripts/benchmark-agent-recovery.ts` to reproduce `agent-recovery-benchmark.json`.

The benchmark compares 30 synthetic jobs per variant, disabling only prepared-read reuse in the baseline. Both variants complete all jobs and make two simulated provider attempts. Model-request slots fall from 6 to 4 per job, and preparations fall from 2 to 1. It also records local in-process timing and data/model-projection bytes. These are controlled orchestration measurements, not production network latency or real model invoices. Real Gemini token usage, dollar cost and provider latency are explicitly null because no live model/provider benchmark was run. Existing live usage metering continues to record observed model tokens and provider latency when authorized real jobs run.

## Files changed for this work

- Shared diagnosis/recovery: `execution-diagnostic.ts`, new `execution-recovery.ts`, `recovery-context.ts`, `objective-recovery.ts`, `argument-construction.ts`.
- Jobs: `jobs/engine.ts`, `jobs/services.ts`, `jobs/context.ts`.
- Workflows: `workflows/engine.ts`, `services.ts`, `store.ts`, `context.ts`, `evidence.ts`, `receipts.ts`, `schema.ts`.
- Evidence/data: `objective-evidence.ts`, `tool-observation.ts`, new `pagination-evidence.ts`, `receipt-data.ts`, `processing-evidence.ts`.
- Learning/chat: `procedure-memory.ts`, `chat-tool-cache.ts`, `chat-tools.ts`, `chat-tool-services.ts`, `app-executions.ts`.
- Regression tests: new discovery, self-correction, argument construction, execution recovery, pagination and receipt-data suites; extended workflow services, workflow execution, procedure memory, chat execution and local PostgreSQL suites; shared synthetic fixture.
- Benchmark/report: `scripts/benchmark-agent-recovery.ts`, `docs/agent-recovery-benchmark.json`, this report.

## Remaining limits

This is bounded recovery, not a guarantee that every Composio operation can complete. Missing authorization, ambiguous customer intent, unavailable operations, exhausted budgets and uncertain external effects remain legitimate blockers. Unknown pagination conventions or incomplete provider metadata must be inspected rather than guessed. Provider-specific receipt semantics still require provider verification; a Composio execution log is not a promise of delivery or business settlement. Confirmed operation patterns do not prove an entire business objective succeeded.

Live integrations and real Gemini latency/token cost need a controlled account-specific validation before production reliability or cost improvements can be claimed. Previously failing synthetic workflows now complete in the covered scenarios; the user's historical live workflows have not been rerun against real providers.

## Final validation

- `npm run typecheck`: passed.
- `npm run build`: passed on the final runtime changes.
- `npm test`: 354 tests, 320 passed, 34 skipped, zero failures. The default suite skips environment-gated integration/database cases.
- `npm run test:jobs:postgres`: rerun after the final changes; 20 job tests and 14 campaign-state tests passed against disposable local PostgreSQL/PostgREST, with no skips or failures in that run.
- `git diff --check`: passed.
- Final controlled benchmark: 30/30 synthetic jobs completed in each variant; model-request slots 6 → 4; preparations 2 → 1; provider attempts 2 → 2. Median local in-process time was 1.284 ms → 0.881 ms in this run. This timing excludes provider/network latency and actual Gemini calls and is not a production latency claim.
- The 5,000-row deterministic aggregate used zero model calls. Its stored source data was 158,903 bytes; its compact model projection was 543 bytes. This is a byte measurement, not a measured token or dollar saving.
