# Auvantra Runtime v2: Architecture and Migration Plan

One runtime for Alex and every automation. Written December 12, 2026 from a code audit of `ttvfrager201/Auvantra` (single commit `3d04df3`). No production traces were available, so every finding is from code, not from live incidents.

## 1. Decisions in one page

| Question | Decision |
| --- | --- |
| Engines | Replace four overlapping engines (legacy chat loop, Mastra path, workflow engine, job engine) with **one run kernel**. |
| Mastra | **Remove.** See section 12. |
| Model access | One internal **AI gateway** calling OpenRouter. Haiku-class for most work, Sonnet-class only for planning, ambiguity and high-stakes drafting. Model IDs and prices are configuration, never code. |
| Tool calling | **Native typed tools** retrieved per request from a cached catalog. No `discover -> schema -> execute(argumentsJson)` loop. |
| Planning | A typed **Plan** (DAG) with dependencies and machine-checkable completion criteria. The same format is the saved workflow. |
| Execution | **Deterministic code** runs the plan: pagination, collection mapping, parallelism, retries. Models are called only at explicit `llm` nodes. |
| State | **PostgreSQL** (Supabase) for runs, steps, effects, receipts, events, memory and cost. SQLite is retired for execution state. |
| Background work | HTTP only creates a run and tails its events. Workers execute, independent of any request. |
| Completion | Criteria evaluated against **receipts**. No regex on questions or answers. |
| Simple requests | A greeting is one Haiku call. Creating 20 records is one planning call plus 20 deterministic tool calls. |

## 2. What the audit found (drives the design)

1. Four engines with overlapping state machines; fixes landed in different places.
2. Incident-specific rules live in prompts and regexes (Gmail "latest five", invoices vs sales orders, Monday.com "Employee1..20"); completion is judged by regexes on wording.
3. Meta-tool discovery costs a model round trip per step; hard caps (6/6/12 rounds, 14 model requests, top-12 discovery) break long retrievals; pagination and collections are left to the model.
4. An LLM intent call precedes every non-trivial message; "routing" is a quota failover list of flash-lite models with limits like 15 RPM and 500 RPD.
5. Context is dropped oldest-first with no durable memory.
6. Saved automations re-run discovery, a decision call and a verification call at every step; sequential workflows have static arguments and no data bindings.
7. Receipts, idempotency, continuations, workflow runs and quotas sit in single-node SQLite beside Supabase Postgres; the README states one instance only.
8. Interactive work is squeezed into a 50 s HTTP request with a handoff after \~30 s.
9. Tests were deleted, so nothing guards regressions.

## 3. Request tiers (avoid overengineering)

Every interactive message enters at the cheapest tier that can succeed and escalates only on evidence.

| Tier | When | Model calls | Planner |
| --- | --- | --- | --- |
| **T0 Converse** | Entry router finds no relevant tool, workflow or entity for a short message (greeting, "what can you do") | 1 Haiku, no tools | No |
| **T1 Act** | A few relevant tools match; simple lookup or single write | Haiku with up to 12 native typed tools, max 6 iterations | No |
| **T2 Plan** | Dependencies, collections, schedules or triggers, or the T1 model calls `plan_task` | 1 Sonnet planning call, then deterministic execution; Haiku only at `llm` nodes | Yes |
| **T3 Compile** | User wants it reusable or recurring | Plan -> validated, versioned workflow; user approves scopes and cost estimate | Yes |
| **Automation run** | Schedule, event or manual run of a compiled version | **Zero** model calls unless the spec has `llm` nodes or a failure needs repair | No |

The entry router is deterministic: normalize text, score it with BM25 over the workspace's connected-tool index, workflow names and memory entities, then compare to thresholds tuned on a golden set. It makes no model call. A wrong T0 guess is recoverable because the T0 prompt includes an `escalate` option that re-enters at T1.

The per-message intent-classification call is removed. Deterministic policy (`intent-policy.ts`) stays and runs first; the planner returns a `risk` field that feeds the same policy results (`BLOCKED`, `NEEDS_CLARIFICATION`, `ALLOWED_WITH_APPROVAL`). A model call happens only when the deterministic pass flags ambiguity.

## 4. Components

```
UI (unchanged) -> /api/chat, /api/jobs, /api/workflows (facades, same shapes)
                     |
              Run Service (API)  -- creates run, admission, returns stream
                     |
   PostgreSQL: rt_runs, rt_steps, rt_effects, rt_receipts, rt_events, ...
                     |
   Workers (N replicas, Railway)
     Claim loop -> Kernel
        Entry router -> Agent loop (T0/T1) | Planner (T2) | Compiler (T3)
        Executor (DAG scheduler, node runners)
        Tool layer (index, schema cache, validator, dispatcher)
        Verifier (criteria over receipts)
        Context manager (summaries, memory, artifacts)
        AI gateway (OpenRouter, router, ledger, budgets)
     Scheduler tick | Trigger intake (Composio webhook)
```

**Run Service.** Authenticates with the existing Supabase session, checks entitlement and budget (existing `billing.ts`, `usage-reservations.ts`), inserts a run with a client request key, and returns an SSE stream that tails `rt_events`. Closing the tab does not stop the run.

**Kernel.** A worker claims a run and drives it. State is reconstructed from the database every time, so any worker can resume any run.

**Executor.** Topologically schedules ready nodes. Node kinds:

| Kind | Behavior |
| --- | --- |
| `call` | One typed tool call; arguments built from literals and bindings; validated against the cached schema before dispatch |
| `paginate` | Repeats a read using declared cursor path until exhausted or a cap; records `partial` honestly if capped |
| `map` | Applies a node template to each item of a collection with bounded concurrency; each item gets its own idempotency key from an item identity expression |
| `select/filter/group/dedupe/aggregate` | Pure functions over stored results; reuses decimal-safe `evidence-analysis.ts` |
| `llm` | Extract, classify, draft or summarize with an output schema and a declared tier |
| `branch` | Condition over typed values (small expression language, no `eval`) |
| `approval` | Blocks until a bound approval is granted |
| `wait` | Timer or event |

Bindings look like `{"$ref":"n1.items[*].id"}` and `{"$tpl":"Hi {{item.name}}"}`. Results larger than a small threshold are stored as artifacts and referenced by handle.

**Verifier.** The plan carries completion criteria such as `{receipt: n3, successful: true}`, `{count: n2.items, op: ">=", value: 1}`, `{path: n4.status, equals: "sent"}`. They are evaluated by code. A semantic criterion (`llm_judge`) exists but is rare, runs on Haiku, and can only confirm what receipts already show.

## 5. Execution lifecycle

1. **Ingest.** Request key makes retries idempotent (`unique(org_id, request_key)`).
2. **Admission.** Membership, employee access, entitlement, deterministic intent policy, budget reservation. Failures return before any model call.
3. **Route.** Entry router picks T0, T1 or T2.
4. **Plan (T2).** One Sonnet call returns Plan JSON. It is validated: DAG acyclic, every tool exists and is granted, arguments satisfy schemas or are bound to upstream outputs, effects classified from catalog hints (`tool-capability.ts`), scopes within the user's permissions. An invalid plan gets one repair call with the validation errors, then fails clearly.
5. **Approval.** Writes follow the existing approval policy. The approval is bound to a hash of tool, version, account and arguments, with expiry. Unknown-effect tools require approval, as today.
6. **Execute.** Workers run ready nodes in parallel. Reads parallelize up to a per-run and per-org-toolkit limit. Writes serialize per resource key unless the plan declares them independent.
7. **Verify.** Criteria checked against receipts. Missing evidence yields `partial` or `blocked` with exact reasons, never a success claim.
8. **Synthesize.** One streamed Haiku call (Sonnet for flagged high-stakes drafts) writes the answer from receipts and projections only.
9. **Finalize.** Settle credits and cost, write memory candidates, emit `done`.

At any point a worker can die. The run's lease expires, another worker claims it, and execution resumes from step state.

## 6. Tool layer

- **Catalog and schema cache.** `rt_tool_catalog` (global, no tenant data): toolkit, tool slug, version, JSON schema, effect hints, description, search vector. Refreshed from Composio on a schedule and on version mismatch. Schemas are re-verified against the cached version at dispatch, preserving today's "fail closed on stale schema" behavior.
- **Per-request retrieval.** BM25 over the catalog filtered to the workspace's connected, granted toolkits returns up to 12 candidates. They are passed as native function declarations with real schemas. The model calls `GMAIL_FETCH_EMAILS` directly; there is no discovery round trip.
- **Validation and repair.** `ajv` validation before dispatch (existing `workflows/tool-contract.ts`). A validation failure triggers at most one cheap repair call with the error text; deterministic fixes (type coercion, identifier resolution via `account-identifier-resolver.ts`) run first and cost nothing.
- **Pagination and collections.** Executor primitives, driven by schema hints (cursor/page inputs) and the plan, not by the model.
- **Observation projection.** The model sees counts, field projections and a handle, and can call `read_artifact(handle, path)` for more. This keeps context small without hiding data from verification.

## 7. AI gateway, routing and margins

**Gateway.** One module, `chat(request) -> {text, toolCalls, usage, costMicros, model}`. It speaks OpenRouter's OpenAI-compatible API (tools, streaming, `usage.include` for cost, fallback model lists, Anthropic prompt caching through cache-control blocks). These capabilities must be re-verified against OpenRouter's current docs in a contract test before cutover. Everything provider-specific stays behind this interface.

**Routing policy** (data, not code; stored in `rt_routing_policy`, hot-reloadable):

| Work | Default tier | Escalate when |
| --- | --- | --- |
| Converse, T1 loop, extraction, classification, argument repair, summarization | Haiku | Two consecutive validation failures or low-confidence output -> Sonnet once |
| Planning, compile, ambiguous objectives, high-stakes drafts | Sonnet | Never auto-escalates further |
| Verifier `llm_judge` | Haiku | Rare |

Adaptive reasoning: thinking/reasoning budget is set per node by tier and risk (off for T0/T1 and extraction; modest for planning), not globally.

**Cost accounting.** Every model call and every tool call writes a row to `rt_usage_ledger` (tokens, cached tokens, provider-reported cost, model, run, step, org). Existing work-credit billing (`work-credit-policy.ts`, `usage-reservations.ts`) is preserved: the ledger is the source for credits, and the existing reservation is made before a call and settled after.

**Margin budgets, from `billing.ts` plan prices.** Target: AI plus payment cost at most 15% of revenue. Estimated Stripe fee is 2.9% + $0.30 (verify against the account's actual rate). Illustrative AI budget per active month:

| Plan | Price | 15% cap | Est. Stripe fee | AI budget | Work credits | Budget per credit |
| --- | --- | --- | --- | --- | --- | --- |
| Starter | $19 | $2.85 | $0.85 | \~$2.00 | 1,000 | \~$0.0020 |
| Pro | $39 | $5.85 | $1.43 | \~$4.40 | 3,500 | \~$0.0013 |
| Business | $99 | $14.85 | $3.17 | \~$11.70 | 12,000 | \~$0.0010 |

With today's policy of 1,000 tokens per credit, a fully used Starter plan is 1M tokens. At illustrative $1 in / $5 out per million tokens (Haiku-class) and a 4:1 input-to-output mix, that is about $1.80, inside budget. The same tokens on Sonnet-class pricing (illustrative $3/$15) are about $5.40, which exceeds it. Therefore: Sonnet share must stay small, prompt caching is mandatory for static prefixes (tool declarations, system prompt, summaries), and the OpenRouter credit-purchase fee must be added to COGS. Real unit prices are loaded from configuration; the figures above are placeholders to be replaced before any margin claim.

**Degradation ladder** when a run or org nears budget: skip optional `llm` nodes -> force Haiku -> shrink tool candidate set -> compress context harder -> finish with partial results and receipts. The free plan gets a small fixed AI budget (decision needed).

## 8. Memory and context

- **Rolling conversation summary.** When history exceeds a token threshold, a Haiku call compresses older turns into a structured summary (decisions, entities, open tasks, preferences). Recent turns stay verbatim. Stored in `rt_conversation_summaries` with the message id it covers, so it is incremental.
- **Persistent memory.** After runs that produced durable facts, a gated Haiku call proposes memory items (scope: user, agent, workspace, workflow). Stored with source run, confidence, optional expiry. Retrieval starts with Postgres full-text; pgvector is a later optimization, not a prerequisite.
- **Artifacts.** Large tool outputs are stored once, referenced by handle, and projected for the model.
- **Untrusted data rule.** Retrieved content and memory text are always labeled data. Plans can only be changed by the repair path, which cannot add effects outside approved scopes.

## 9. Recovery: reads versus writes

All external calls go through `rt_effects` with a stable idempotency key:

`sha256(org, run-or-workflow-version, node, item-key-or-args-hash)`

**Write protocol (two-phase, transactional):**

1. `INSERT ... ON CONFLICT DO NOTHING` an effect row (`planned`). If one exists as `succeeded`, return its receipt. If `dispatched` or `unknown`, do **not** dispatch again.
2. In one transaction, mark `dispatched`, increment attempt, commit.
3. Call the provider (send the provider-side idempotency key when the tool supports one).
4. Mark `succeeded` with receipt, or `failed` with an error class.

A crash between steps 2 and 4 leaves `dispatched`. The reaper moves it to `unknown` once the lease lapses. If the tool has a registered **reconcile probe** (read-back by a natural key), it resolves `unknown` to `succeeded` or `not_applied`; otherwise the effect surfaces as "needs review" in Activity and only dependent nodes block. **Writes with unknown outcome are never auto-replayed.**

**Reads** are replay-safe: retry up to 3 attempts with jittered backoff on 429/5xx/timeouts. This fixes the current limitation where interrupted reads are blocked by write tombstones.

Error classes: `retryable`, `auth_expired` (run moves to `waiting_reconnection`, resumes when the connection is renewed), `validation` (deterministic fix, then one repair call), `permission`, `permanent`.

## 10. Streaming and background execution

Workers append to `rt_events` (monotonic id per run). The API streams events after a cursor (poll every 250-500 ms, or Supabase Realtime), so reconnecting resumes without loss. Event types map one-to-one onto today's `ChatEvent` shapes (`delta`, `activity`, `apps`, `tool_result`, `continuation`, `done`) so the dashboard needs no change. Workers hold a direct connection and use `LISTEN/NOTIFY` to wake instantly for interactive runs; polling is the fallback.

## 11. Database design

All tables are new, additive, prefixed `rt_`, carry `org_id`, and have row-level security keyed to the existing organization-membership model (helper to be confirmed from `202610240001_foundation.sql`). Child tables use composite foreign keys `(org_id, parent_id)` so a row can never reference another tenant.

| Table | Purpose | Key columns / constraints |
| --- | --- | --- |
| `rt_runs` | One row per interactive, task, scheduled or event run | `id, org_id, user_id, agent_id, kind, conversation_id, workflow_version_id, trigger_id, objective, tier, status, plan jsonb, plan_hash, budget jsonb, cost_micros, lease_owner, lease_until, heartbeat_at, attempt, request_key`; `unique(org_id, request_key)` |
| `rt_steps` | DAG nodes with state | `run_id, node_id, kind, depends_on text[], status, input jsonb, output_ref, criteria jsonb, attempts, started_at, finished_at`; `unique(run_id, node_id)` |
| `rt_effects` | Every external call, the idempotency ledger | `id, org_id, run_id, node_id, item_key, toolkit, tool, tool_version, effect, args_hash, idempotency_key, status (planned/dispatched/succeeded/failed/unknown/not_applied), attempt, error_class`; `unique(org_id, idempotency_key)` |
| `rt_receipts` | Immutable evidence | `effect_id, payload_hash, summary jsonb, artifact_id, provider_ref`; append-only trigger |
| `rt_artifacts` | Stored large outputs | `id, org_id, run_id, bytes, content jsonb, hash, expires_at` |
| `rt_events` | Progress stream and audit | `id bigserial, run_id, org_id, type, data jsonb, created_at`; append-only |
| `rt_approvals` | Bound approvals | `run_id, node_id, action_hash, status, requested_for, decided_by, expires_at` |
| `rt_workflows`, `rt_workflow_versions` | Reusable compiled automations | version spec jsonb, `spec_hash`, source prompt, scopes, limits, estimated cost, `approved_by`; versions immutable |
| `rt_triggers` | Schedules and events | `kind, config, timezone, next_fire_at, composio_trigger_id`; claimed with `FOR UPDATE SKIP LOCKED` |
| `rt_trigger_events` | Dedupe of fires | `unique(trigger_id, fire_key)` (schedule time or provider event id) |
| `rt_tool_catalog` | Global tool metadata and schemas | `toolkit, tool, version, schema, effect_hints, tsv`; no tenant data |
| `rt_tool_policy` | Per-tool reconcile probes, rate limits, retry class |  |
| `rt_conversation_summaries`, `rt_memory_items` | Context memory | scope, text, source\_run, confidence, tsv, expiry |
| `rt_usage_ledger` | Central cost accounting | `org_id, run_id, node_id, kind (model/tool), model, tier, tokens, cached_tokens, cost_micros, credits`; append-only |
| `rt_routing_policy` | Hot-reloadable model routing and budgets | versioned |

Claiming work: a SQL function selects runs with expired leases or `queued` status using `FOR UPDATE SKIP LOCKED`, respects each plan's `concurrentJobs` cap, and sets `lease_owner/lease_until`. Workers heartbeat every 10 s and extend the lease to 45 s.

## 12. Mastra: keep or remove?

**Remove.** The code uses `Agent.generate`, `createTool` and `new Mastra({agents})` with logging disabled, plus an 800-line directory of adapters that bridge Gemini to the framework's model interface. All state, budgets, checkpoints, idempotency, approvals and receipts are already outside Mastra. What the framework offers (agent loop, tool wrapper, memory, workflow suspend/resume, tracing) either duplicates what the Postgres kernel must own, or would introduce a second persistence layer that has to be reconciled with receipts and tenant isolation. A tool-calling loop against an OpenAI-compatible endpoint is about a hundred lines, fully testable, and not coupled to a fast-moving framework version (pinned to exactly 1.83.0 today). The Mastra path is also disabled by default and, per its own documentation, never validated live. I have assessed this from how the repository uses it, not from a full review of Mastra internals. Revisit only if a concrete gap appears that the kernel cannot fill cheaply.

## 13. Remove and preserve

**Remove after parity tests pass (not before):**

- `src/lib/mastra/*` and `@mastra/core`, plus `@ai-sdk/provider` if nothing else uses it
- the hand-rolled loop in `chat-generation.ts`; the meta-tool declarations in `chat-tools.ts`
- `workflows/engine.ts` and `jobs/engine.ts` tick loops, `workflows/store.ts`, `chat-continuation-store.ts`, `chat-continuation-worker.ts`
- SQLite execution state in `app-executions.ts`, `queue-health.ts`, `chat-source-evidence.ts`, `procedure-memory.ts`
- `gemini/` scheduler, router and store, and `@google/genai` (Gemini remains reachable through OpenRouter if wanted)
- regex gates: `chat-intent.ts`, the activity/content regexes in the chat loop, answer-wording regexes, and incident-specific prompt text
- `campaigns/` engine only if its function is expressible as workflow nodes; otherwise it stays and is routed through the kernel (to be confirmed)

**Preserve:**

- Supabase auth, organizations, membership and RLS; Stripe, plans, entitlements, `usage-reservations`, `workspace-usage`, billing admin
- Composio account binding (`composio.ts`), `integration-permissions.ts`, `account-identifier-resolver.ts`
- `tool-approval.ts` and the deterministic part of `intent-policy.ts`; `tool-capability.ts` (catalog-derived READ/WRITE/UNKNOWN)
- `workflows/tool-contract.ts` (ajv validation) and `evidence-analysis.ts` (decimal-safe aggregation), reused as executor primitives
- Receipt and card shapes the UI renders (`chat-apps.ts`), and the `/api/chat`, `/api/jobs`, `/api/workflows`, `/api/webhooks/composio` contracts, kept as facades over the new tables
- Website and dashboard code: untouched

I have read some of these files only in part. Each one is removed only when a test proves its responsibility is covered.

## 14. Migration strategy

| Phase | Change | Exit criteria |
| --- | --- | --- |
| **0** | Test harness: fake Composio and fake gateway, in-process Postgres (PGlite) for unit tests, local Supabase for RLS/integration; golden-task suite | CI runs green; harness reproduces today's known failures |
| **1** | Additive `rt_*` schema, store, claim/lease, effects protocol | Crash-recovery and idempotency tests pass |
| **2** | Plan spec, validator, executor (map, paginate, parallel, bindings, verifier) | 20-record and pagination acceptance tests pass with zero model calls in execution |
| **3** | AI gateway, router, cost ledger, budgets | Contract tests against OpenRouter; margin report from ledger |
| **4** | Agent loop T0/T1, planner, context manager, SSE adapter | Golden tasks pass; UI event shapes unchanged |
| **5** | Workflow compiler, triggers, scheduler; backfill | Existing workflows compile or are flagged for review |
| **6** | Shadow mode: planner runs read-only on real prompts; compare plan quality and cost | Agreed pass rate |
| **7** | Per-org cutover flag in the database (not a file): internal workspace reads -> writes with approvals -> percentage rollout. Dual-write effects so both engines respect the same tombstones | No duplicate effects; cost within budget |
| **8** | Cut scheduled and event automations by org; drain in-flight old runs | Zero old-engine claims for 14 days |
| **9** | Delete old engines and SQLite execution state | Typecheck, build, full suite green |

**Backfill.** Existing workflow definitions become `rt_workflow_versions` (sequential steps map directly to nodes; agent-mode ones are marked "needs recompile" and are not scheduled until reviewed). SQLite write receipts and tombstones are imported into `rt_effects` **before** any cutover so nothing already done can be replayed. Rollback is a per-org flag while old code exists; the shared effects ledger prevents double execution in either direction.

## 15. Acceptance tests (initial targets, to be calibrated)

| # | Scenario | Pass condition |
| --- | --- | --- |
| A1 | "Hello" | Exactly 1 model call, Haiku tier, 0 tool calls, no plan |
| A2 | Single lookup with one matching tool | At most 2 model calls; 1 tool call; answer cites receipt |
| A3 | Create 20 records | 1 planning call; 20 provider calls; 0 model calls during execution; 20 receipts |
| A4 | Worker killed mid-run (after 10 of 20 creates) | A second worker completes; exactly 20 effects total; none duplicated |
| A5 | Crash after dispatch, before receipt, on a write | Effect becomes `unknown`; not replayed; surfaced for review; independent nodes continue |
| A6 | Read returns 503 twice then succeeds | Succeeds on attempt 3; recorded retries; no model call |
| A7 | Paginated list with 5 pages | All pages read by the executor; criteria check count; 0 model calls for paging |
| A8 | Expired connection | Run enters `waiting_reconnection`; resumes after reconnect; no repeated writes |
| A9 | Tenant isolation | Org A cannot read or claim org B's runs, effects, memory or workflows (RLS and query tests) |
| A10 | Approval required | Write blocked until bound approval; changed arguments invalidate it |
| A11 | Prompt injection in tool output | Cannot change plan, add effects or alter scopes |
| A12 | Completion claim without receipt | Run cannot be marked `completed`; verifier reports the missing criterion |
| A13 | Scheduled workflow, 100 fires | One run per fire time; duplicate triggers deduped; 0 model calls for a spec without `llm` nodes |
| A14 | Budget exhaustion | Degradation ladder engages; run ends `partial` with receipts; cost never exceeds the run cap by more than one call |
| A15 | Long conversation | Context stays under budget; summary preserves stated decisions; recall test passes |

Measured per release: median and p95 cost per request class, model calls per request class, time to first streamed event, duplicate-effect count (must be 0), and gross margin by plan from `rt_usage_ledger`.

## 16. Risks and open items

- **Data handling.** Customer content will transit OpenRouter and the underlying providers. Confirm data-retention settings, a data-processing agreement, and update the privacy disclosures before cutover.
- **Model IDs and prices.** Must be verified against OpenRouter's live model list; routing policy is configuration for this reason.
- **Direct database credential.** Workers need a dedicated Postgres role scoped to `rt_*`, kept in the worker environment only. The README currently says no service-role key is needed; this is a deliberate change.
- **Composio behavior.** Parallelism limits, rate limits, pagination conventions and provider idempotency support vary per toolkit and must be recorded in `rt_tool_policy` from real runs. Nothing here has been verified against live accounts.
- **Reconcile probes** exist only for tools where a safe read-back is possible; everything else relies on the "needs review" path.
- **Free plan.** Needs an explicit AI budget decision.
- **Existing data locations.** Some job tables already live in Supabase while workflow runs and receipts are in SQLite; the exact authoritative sources must be mapped before backfill.
