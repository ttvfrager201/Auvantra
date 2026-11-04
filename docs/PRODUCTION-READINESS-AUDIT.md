# AgentOS production-readiness audit

Audit date: 2026-11-03. Phase 1: repository inspection and baseline verification.

This report describes the current working tree, including substantial pre-existing uncommitted implementation. It does not certify deployed infrastructure or live integrations. No provider actions, sends, payments, database migrations, or deployment changes were performed for this audit.

## Baseline

- `npm test`: 247 tests, 233 passed, 14 skipped, zero failures. The skipped tests require configured PostgreSQL/PostgREST; this run does not validate SQL leases or RLS against a running database.
- `npm run typecheck`: passed.
- Production build, browser tests, live-provider tests, and production worker supervision were not verified in this audit.
- Existing documentation records previous live Gmail/Sheets checks. Those are historical reports, not fresh verification of this working tree or proof of universal integration support.

## Preserve these systems

- `src/lib/jobs/engine.ts`, `store.ts`, and `supabase/migrations/202610300001_autonomous_jobs.sql`: durable objective-driven execution, receipt checkpoints, lease claims, effect reservations, budgets, review checkpoints, and conservative unknown-write handling.
- `src/lib/workflows/services.ts` and `tool-contract.ts`: actual provider schemas, immutable tool versions, argument validation, and one pre-dispatch argument-repair attempt.
- `src/lib/tool-approval.ts`, workflow policy, and integration permissions: server-side authorization and exact action binding. Job account boundaries are checked separately in `bindSources`.
- Existing Gemini routing and shared quota accounting; do not replace or bypass them.
- Signed Composio webhook handling, persisted scheduling and event mappings, and legacy workflow execution.
- Spreadsheet content evidence and exact campaign previews. These are useful safeguards even though their specialized recovery logic is not yet a universal capability system.

## Smallest shared root causes

### 1. Discovery differs between execution paths

`src/lib/chat-tool-services.ts` filters discovery by active accounts' auth configuration IDs and scopes its metadata cache using identity and authorization metadata. In contrast, `src/lib/jobs/services.ts` calls `discoverWorkflowTools`, which searches by toolkit alone in `src/lib/workflows/services.ts`.

Workflow search takes twelve provider search results or a bounded 200-tool fallback (1,000 for spreadsheet intent), then ranks twelve candidates. Autonomous discovery runs across every account in the job definition and truncates the flattened result to 100. This can omit a useful capability, include capabilities unavailable to a particular auth configuration, and spend discovery requests on irrelevant connected apps. This is a capability-selection gap, not evidence that execution can bypass existing account checks.

Workflow schema caching uses user identity and slug with a five-minute TTL; autonomous discovery uses employee, purpose, and account IDs with a one-minute TTL. Neither has chat's explicit authorization-fingerprint invalidation. An immutable version check does not itself detect a changed current schema or permission set.

Small repair: share an account-scoped capability catalog between chat and jobs, retain authorization rechecks at dispatch, include permission/configuration/version fingerprints, bound and disclose catalog coverage, and select relevant connected toolkits before retrieving their catalogs. Test two accounts with different auth configurations, revoked grants, missing metadata, and a relevant tool outside the first catalog page.

### 2. Evidence semantics are uneven across capabilities

`src/lib/tool-observation.ts` provides a bounded structural index, not a fully normalized data model or proof of objective coverage. `src/lib/retrieval-capabilities.ts`, `sheet-evidence.ts`, and `jobs/gmail-source.ts` add stronger content checks for particular cases. Monday activity and general completion still rely substantially on model instructions and returned evidence interpretation.

The job engine requires successful, nontruncated receipts and a separate model coverage verdict. This is stronger than accepting an API success alone, but there is no comparable deterministic content contract for every activity, payment, document, and CRM objective. Generic identifiers/status fields cannot prove a payment completed or an activity window was checked.

Small repair: add shared typed observations with source/account/version, content kind, coverage window, pagination completeness, error classification, and receipt certainty. Require the relevant evidence before downstream processing or completion. Preserve specialized adapters where useful. Do not turn a metadata collection or partial empty page into a negative business finding.

### 3. Recovery is bounded but only partially diagnostic

Argument preparation already retries once using the actual schema and validator error before dispatch. The engine persists errors, enforces budgets, uses bounded retry delays for retryable faults, and blocks repeated identical error messages. However, equivalence detection in job failure handling is based on message equality, while unexpected errors can collapse into the same generic message. That can conflate unrelated failures and lose actionable diagnostics. Chat has a separate canonical operation key.

Small repair: persist structured provider error classes and canonical operation/schema fingerprints; distinguish invalid arguments, auth expiry, rate limits, unsupported capability, and uncertain writes. Replan only with useful new evidence. Preserve the existing prohibition on replaying uncertain writes.

### 4. Production execution has an incomplete deployment path

`scripts/workflow-worker.ts` consumes legacy workflows, chat continuations, schedules, and Postgres jobs. `deploy/agentos-workflow-worker.service` supplies a host supervision template. However, `compose.yaml` starts only the web app. The final Docker image includes the Next standalone server, not an explicitly packaged worker runtime with its TypeScript sources and loader. The documented Compose deployment therefore does not establish an execution consumer.

Local permissions, legacy workflows, quotas in some configurations, and chat continuations still require persistent shared storage. Postgres job durability does not remove that requirement. The worker services its queue types sequentially; a slow continuation delays the other queues. Runtime fingerprint tracking omits continuation implementation files, so changing them alone does not trigger the worker's source-reload mechanism.

Small repair: package and supervise the existing worker on a persistent host, verify shared state/configuration, expose per-queue health and oldest pending age, then measure fairness before changing concurrency. Do not substitute a long-running HTTP handler.

### 5. Continuation exhaustion can strand the customer-facing result

`ChatContinuationStore.claim()` marks expired tasks failed after six attempts without returning them for customer-visible finalization. `tickChatContinuation()` finalizes explicit exceptions, but a slice timeout immediately requeues; a queued task with six attempts cannot be claimed again. The maintenance query can mark it failed later, without writing the final assistant message or releasing the matching conversation request. A checkpoint is therefore not sufficient to guarantee a terminal chat response.

Small repair: introduce durable terminal finalization for exhausted continuations, fenced by the exact tenant/conversation/request. Persist an accurate partial or blocked response, release only the matching pending turn, and test exhaustion, restart, cancellation, and persistence failure. Keep result persistence retryable independently of provider execution.

## Requirements coverage

| Area                            | Current assessment            | Remaining requirement                                                                                                                                                                |
| ------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Stack and legacy preservation   | Implemented foundation        | Retain current Gemini, Composio, Supabase and legacy paths                                                                                                                           |
| Simple objective/mode/Start UX  | Partial                       | Scheduling and permissions still require structured choices; audit actual navigation and Advanced boundaries                                                                         |
| Universal discovery             | Partial                       | Shared account-scoped, permission/version-aware capability discovery and catalog coverage                                                                                            |
| Bounded autonomous loop         | Implemented foundation        | Generalize evidence and recovery beyond specialized Gmail/Sheets paths                                                                                                               |
| Dynamic arguments               | Implemented foundation        | Structured provider-error feedback and schema-change invalidation                                                                                                                    |
| Data processing                 | Partial                       | Existing select/filter/compare/sum; reusable grouping, deduplication, pagination and normalized content contracts remain incomplete                                                  |
| Verified procedure memory       | Missing                       | No versioned validated procedure registry, schema revalidation, isolated account memory, or administrator revocation path found                                                      |
| Objective verification          | Partial                       | Receipt checks and separate model verdict exist; general deterministic coverage contracts remain incomplete                                                                          |
| Review/Autopilot                | Implemented foundation        | Preserve conservative policy and exact approval hashes; verify real dispatch separately                                                                                              |
| Safe batch delivery             | Partial, deliberately blocked | Exact Sheets preview exists; approved preview currently becomes blocked pending suppression/sender/capacity checks. No complete generic per-recipient dispatch/reconciliation system |
| Schedules/events                | Implemented foundation        | Natural-language timing confirmation and live subscription/delivery validation remain unverified                                                                                     |
| Fast chat                       | Partial                       | Greeting routing and prepared-tool tests exist; no fresh latency benchmark or production continuation liveness verification                                                          |
| Cost/quota                      | Partial                       | Shared Gemini quota and job counters exist; account-month allowances, complete cost attribution and defect-retry billing treatment are not established                               |
| Stripe subscription enforcement | Missing runtime integration   | Foundation subscription columns and sample billing UI exist; no functioning Stripe checkout/webhook/enforcement path found                                                           |
| Durable workers                 | Partial                       | Lease/restart protections and consumer exist; shipped Compose deployment lacks a consumer and shared-state operational verification                                                  |
| Customer progress/UI            | Partial                       | Persisted events and preview UI exist; some demo/stale messaging remains; full consumer navigation audit pending                                                                     |
| Universal test harness          | Partial                       | Broad mocked capability tests exist; fresh cross-provider and real database verification still required                                                                              |

## Critical acceptance scenarios

These are coverage assessments, not live-provider certifications.

| Test                 | Available evidence                                                      | Unproven portion                                                                        |
| -------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| A: greeting          | Existing chat routing tests                                             | Fresh measured HTTP latency                                                             |
| B: Monday activity   | Mocked board-to-activity continuation test                              | Actual connected account activity, timestamps and complete requested scope              |
| C: sales             | Mocked prepared Shopify order read and generic payment safety tests     | Actual payment-app selection and confirmed transaction semantics                        |
| D: named spreadsheet | Mocked cell-value fallback, exact tab and bounded range evidence tests  | Fresh named-sheet provider run                                                          |
| E: outreach preview  | Mocked exact preview, exclusions, deduplication and approval checkpoint | External suppression/sender/capacity validation; live delivery intentionally not tested |
| F: Gmail trigger     | Source-content guards, event planning and signature paths               | Fresh registered-trigger delivery through the deployed worker                           |
| G: invalid argument  | Schema validation and one safe repair implemented                       | General structured recovery from provider-specific argument rejection                   |
| H: restart           | Receipt/effect reservation tests; SQL recovery implementation           | Fourteen database tests skipped in baseline; supervised worker restart test pending     |
| I: honest blocker    | Completion guards, partial-content and failed-source tests              | Broad objective coverage remains probabilistic outside explicit evidence contracts      |

## Verification gates and implementation order

1. Phase 2: unify authorized discovery and typed observations. Run existing regressions, new account/catalog/content coverage tests, and TypeScript.
2. Phase 3: canonical structured failures and bounded evidence-based recovery; add schema-fingerprinted procedure memory only after defining validation and privacy boundaries. Test revocation, schema changes, and tenant isolation.
3. Phase 4: objective evidence contracts and safe dispatch/reconciliation. Keep batch sending disabled until exact authorization, suppressions, limits, and recipient state are durable and tested.
4. Phase 5: continuation terminal finalization, worker packaging/supervision, queue health/fairness, and natural-language timing confirmation. Use disposable Postgres tests and supervised restart tests with mocked writes.
5. Phase 6: simplify navigation, recovery actions, and evidence-backed progress; keep diagnostics in Advanced.
6. Phase 7: production build, browser checks, disposable database/RLS suite, explicit read-only real-provider tests across representative capabilities, and production deployment verification. Label mocked and live evidence separately.

Stripe enforcement is a separate substantive missing capability, not an existing production system to preserve unchanged. It needs implementation and verification before paid production readiness can be claimed. Live-provider access, deployment state, subscription configuration, and production supervision have not been established by this source audit.
