# Runtime v2 Phase 4

The local branch `runtime-v2-phase-4` starts at reviewed Phase 3 commit `876e84365f98c12ee67ab07318116f9935d45f07`. The repository's architecture document is `Auvantra Runtime v2 Architecture and Migration Plan.md`. Runtime chat is disabled when an organization has no enabled `rt_chat_flags` row. The migration inserts no flags.

## Request and worker contracts

The existing authenticated chat POST admits an idempotent, user-owned turn, charges the existing chat-message allowance once, and tails its events. A separate worker claims that run with the Phase 1 lease and attempt counter. The HTTP connection owns only the event reader. The existing stop facade fences an explicit cancellation. The approval facade queues an exact, expiring decision and returns a pending receipt. A success card requires a provider receipt.

The existing client receives newline-delimited ChatEvent JSON. A client requesting `text/event-stream` receives the same JSON with an event ID. The admission response includes `X-Runtime-Run`. To resume, GET `/api/chat?conversationId=<uuid>&runId=<uuid>&after=<event-id>` or supply `Last-Event-ID`. A pause emits a done frame for that segment. After reconnecting the bound account, repeat the original POST with `X-Runtime-Reconnect: 1` to resume a definitely rejected operation. Unknown writes still require reconciliation. Deleting a conversation cancels outstanding interactive work, removes its transcript and detaches its private audit records.

`npm run runtime:chat-worker` is a separate worker command. It needs the existing server-side Supabase and provider configuration, a PostgreSQL login allowed to assume `rt_worker` through `RUNTIME_DATABASE_URL`, and a configured Phase 3 routing and budget policy. No deployment entrypoint starts this command automatically.

## Execution and architecture differences

- BM25 ranks the connected catalog, workflows, memories and recent conversation. Twelve application candidates is the initial T1 window. A local retrieval request can change the search and expand the window. Positive-match routing and the generic planning and automation vocabularies were exercised with the fixtures. Their thresholds have no real-traffic calibration. The live catalog adapter follows provider pagination. The T0 decision, native calls and advanced planning all use Phase 3 durable attempts. T3 identifies requests for reusable automation and reports that the compiler is unavailable at this phase.
- T1 sends native pinned schemas, persists provider call IDs and continuation data, and drives Phase 2 call nodes. T2 requests a Plan plus a typed intent assessment. Validated Plan data alone is admitted. Both paths apply deterministic policy and exact approvals at dispatch. Catalog refresh, membership and account verification are control-plane metadata reads. Business tool execution goes through the effects dispatcher. A same-response safety assessment covers the proposed native batch. It has no authority to grant access. Interactive plans cannot declare their own writes independent. Separate workers can resume both native batches and admitted plans.
- The merged interfaces use `Plan.criteria`, `limits.costMicros`, `rt_routing_policy`, `rt_usage_ledger` and `rt_spend_attempts`. The controller uses the target-run overload of `rt_claim_run`. The standalone worker polls enabled jobs. SSE is opt-in for compatibility with the existing chat client. Verified receipt cards and projections provide the external-operation response without an extra synthesis generation.
- Private history retains its message roles. Incremental summaries retain a covered-message cursor and verified receipt references. Memory retrieval uses PostgreSQL full-text search, with user, agent, workflow and workspace scope checks. Automatic extraction occurs during metered compaction, and only bounded verbatim user preferences are stored as private memories. Explicit scoped writes, correction, deletion and expiration use the context service. Semantic route quality, summaries and private preference extraction still depend on the configured model.
- The legacy intent engine keeps its existing behavior through a shared action-scope check. The new path reuses existing deterministic action checks, including their existing application-specific safety rules. The new retrieval and planning prompts contain no application-specific task recipes.

## Changed files

| Area | Files |
| --- | --- |
| Interactive runtime, added | `src/lib/runtime/alex/agent.ts`, `context.ts`, `http.ts`, `live.ts`, `planner.ts`, `router.ts`, `turns.ts` in that directory |
| Migration and worker, added | `supabase/migrations/202612120006_runtime_v2_chat.sql`, `scripts/runtime-chat-worker.ts` |
| Shared safety | Added `src/lib/action-scope.ts`. Changed `src/lib/intent-gate.ts` and `src/lib/account-identifier-resolver.ts` |
| Existing runtime integration | `src/lib/runtime/dispatch.ts`, `effects.ts`, `executor.ts`, `validator.ts`, `gateway/chat.ts` |
| Chat compatibility facades | `src/app/api/chat/route.ts`, `src/app/api/chat/stop/route.ts`, `src/app/api/chat/tool-approval/route.ts` |
| Commands, tests and report | Changed `package.json`, `tests/runtime/harness.ts` and `tests/runtime/integration/postgres.test.ts`. Added `tests/runtime/alex-golden.test.ts` and this report |

## Golden tasks and acceptance coverage

The suite uses scripted OpenRouter responses, fake Composio operations and a fresh PGlite database per test. A scored turn succeeds when its expected status, clarification decision and scenario-specific assertions pass. Completion accuracy measures agreement with the fixture's expected terminal or waiting state. Model and integration call counts come from dispatch observations or the asserted fake counters. Cost uses fixture pricing in microdollars. The fast and advanced models are scripted independently of the tool provider. Ordinary conversational prose is model-authored. External-action status and receipt cards are generated by the runtime. These fixtures measure orchestration and accounting. They cannot measure live reasoning quality.

| Acceptance scenario | Model calls | Integration calls | Known fixture cost, µUSD |
| --- | ---: | ---: | ---: |
| A1 greeting, one fast call without a tool or planner | 1 | 0 | 2 |
| A2 simple lookup, receipt and ChatEvent shape | 2 | 1 | 5 |
| Five complete message bodies, independent calls under the toolkit cap | 3 | 6 | 12 |
| Follow-up resolves previous records and a correction, two turns | 4 | 2 | 10 |
| Ambiguous identifier and bounded invalid-argument repair | 2 | 0 | 4 |
| Native retrieval expands beyond the initial candidate limit | 3 | 1 | 7 |
| Multi-application dependency plan and decimal-safe financial total | 1 | 2 | 4 |
| Twenty approved creates, zero execution-time model calls | 1 | 20 | 22 |
| Missing receipt prevents a success claim | 1 | 0 | 2 |
| Browser disconnect, committed-event replay and compatible stream frames | 1 | 0 | 2 |
| Worker interruption after a successful write, durable resume without replay | 2 | 1 | 5 |
| A15 long-context compaction, decisions and recent roles | 2 | 0 | 4 |
| Hostile memory and tool output cannot dispatch unoffered operations | 3 | 1 | 7 |
| Reconnection verifies the bound account before retrying the rejected read | 2 | 2 | 5 known |
| Explicit cancellation fences the worker and T3 defers compilation | 0 | 0 | 0 |
| Unsafe native batch stops before approval or dispatch | 1 | 0 | 2 |
| Invalid planner grant gets one structured repair before execution | 2 | 1 | 5 |
| T0 to T1 to T2 escalation carries verified results | 4 | 2 | 10 |
| Ambiguous connected accounts require explicit selection | 1 | 0 | 2 |

The measurements cover 20 scored turns. All 20 reached the expected state and 0 produced unnecessary clarifications. They used 36 model attempts and 39 integration attempts, with 110 µUSD in known fixture observations. The rejected connection attempt had no measured provider cost. Its unknown amount is excluded from that sum. The separate privacy, disabled-flag and deletion tests check access, admission and durability directly. The Phase 1–3 suites continue to cover A3–A12 and A14 where defined, including unknown writes, budget exhaustion, cancellation, settlement and lease fencing.

## Verification limits

All integration and model results in this report come from fakes. Actual model choice quality, OAuth expiry responses inside provider-specific success envelopes, OpenRouter's acceptance of the full planner schema, and real cross-application results require separate verification. The tests exercise stream bodies and the database role policies locally. The separate `npm.cmd run test:runtime:rls` suite includes a same-organization peer check for private runs, receipts and memories. This machine had no configured `RUNTIME_SUPABASE_URL` for a migrated loopback Supabase instance. A deployed browser through a reverse proxy, service-role polling against full Supabase, and multi-replica PostgreSQL scheduling were not exercised. Extremely large individual history messages or plans can exhaust context and stop a turn. No customer flag was enabled, no live credits were spent and no migration or commit was pushed.

## Local checks

| Command | Result |
| --- | --- |
| `git switch -c runtime-v2-phase-4 876e843` and `git rev-parse HEAD` | New branch at the full reviewed commit shown above, checked before edits |
| `npm.cmd run typecheck` | Exit 0 |
| `npm.cmd run build` | Compiled and generated 31 of 31 static pages. Exited 1 at the Next.js 16.4.3 security advisory. An identical retry exited 0 with the warning visible. The dependency upgrade is outstanding. |
| `npm.cmd run test:runtime` | Exit 0, 77 passed, 0 failed, 0 skipped in 95.38 seconds. This includes all 55 Phase 1–3 regressions and 22 Phase 4 tests. |
| `npm.cmd run test:runtime:golden` | Exit 0, 22 passed, 0 failed, 0 skipped |
| `node --import tsx --test --test-name-pattern='Deleting a conversation\|Private memory\|A1 greeting' tests/runtime/alex-golden.test.ts` | Exit 0, 3 passed in the targeted owner-role and deletion check |
| `git diff --check` and `git diff --cached --check` | Exit 0, including the new files in the staged check |

An intermediate test run caught a migration delimiter error in the conversation deletion trigger. The corrected migration loads in fresh PGlite databases. The Next.js build recommendation was left enabled throughout.
