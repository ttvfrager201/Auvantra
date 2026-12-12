# Phase 5 · Compiled automations

Branch `runtime-v2-phase-5` starts at reviewed Phase 4 commit `cca9442a90881065b358f95e79710ed0b65d0f49`. The base was verified with `git rev-parse HEAD` before editing. This work is local. Customer flags, deployment configuration and legacy engines retain their previous settings.

## From proposal to execution

T3 calls the advanced metered planner at creation or edit time. It presents a draft containing its objective, Plan, dependency and binding expressions, account and tool versions, contract fingerprints, completion criteria, scopes, trigger and limits. The owner reviews an immutable version. Its specification hash covers the full configuration. Unknown pricing or an LLM node yields a null estimate. Known priced calls use retry, page and item bounds. Estimates cover execution only.

Activation installs the reviewed version. Edits to an active workflow produce a separate pending version. Each enqueued run holds a foreign key to its version. Each tick checks current membership, permissions, account grants, policy limits, cached contracts and the stored hash before calling Phase 2's executor. Source data from a verified event enters the Plan through a typed `event_input` node. Deterministic nodes and receipt verification use no models.

Workflow-level approval permits scheduling. A concrete write still needs a Phase 2 approval. The owner can separately authorize a literal, nonsensitive call for repeated execution through `authorizeRecurring`, supplying the active version and spec hash, node ID, exact action hash and expiration (up to 30 days). New occurrences inherit that exact decision. Expired, changed, bound, sensitive or unknown writes require per-action review. The legacy workflow editor cannot express this new grant. A changed, failed or uncertain write never grants a repair permission.

Repairs accept typed contract drift or argument-validation failures. They supply the previous Plan and failure evidence to a bounded Phase 3 operation. They enforce the previous tool/account/version/effect set, scopes, trigger and maximum limits. Each proposed revision needs review. A repeat repair request for the same failed run returns its saved revision. Connection, permission and temporary provider failures use the existing reconnection, retry and reconciliation paths.

## Scheduler and webhook semantics

- A scheduler transaction locks the workflow and due trigger with `FOR UPDATE SKIP LOCKED`. It writes the fire, pinned run and allowance decision together and advances the schedule. The committed UTC due instant identifies each scheduled fire. A rolled-back transaction leaves the fire due. An execution takes a separate renewable, fenced run lease.
- The scheduler coalesces missed periods into one due occurrence and computes the next time after the current tick. A queued, running, blocked or reconnecting run of any version of the workflow suppresses the overlapping scheduled occurrence. Its fire stays recorded with a null run. A saturated org defers admission. Intervals advance from the tick time. Daily, weekly and monthly schedules use the existing IANA wall-clock scheduler. It skips a nonexistent local minute and takes the first occurrence of a repeated minute.
- Composio verification uses the installed SDK's `triggers.verifyWebhook` and the raw body, signed ID, timestamp, signature, configured secret and five-minute tolerance. V3 uses the verified provider event ID. Older accepted envelopes use the signed delivery ID and must contain sufficient account, event and user identity. Event deduplication also spans versions of the same workflow. Distinct events can arrive out of order. Delivery order does not establish business order.
- Registration reserves the account and event type before remote upsert. It meters type lookup and upsert individually with retries disabled on the SDK client. Unknown registration outcomes retain their reservation and pending source marker. They need reconciliation against the provider before another registration. An identical reviewed source can transfer at activation. A conflicting source or a different configuration for the same live subscription requires operator review.
- An authenticated event can enqueue work even when execution capacity is occupied. Worker admission enforces the org concurrency cap. Scheduled and manual runs use the existing workflow allowance. Every new execution checks org spending headroom and each external model or integration dispatch uses Phase 3 reservations and the append-only usage ledger. An exhausted budget yields a partial run. SQL reporting shows elapsed duration, status, dispatch counts, retries, known cost and unknown-cost attempts.

## Compatibility and differences from the architecture

Phase 1 already supplies the immutable `rt_workflow_versions` table and uses `source_prompt`, `spec`, `spec_hash`, `estimated_cost_micros` and `next_fire_at`. Phase 5 records later human decisions in separate immutable review rows. It uses the existing `rt_runs.attempt` fence, `rt_claim_run` via the targeted claim adapter, and the Phase 2 verifier. PostgreSQL transaction locks protect short scheduler claims. No remote operation runs while a scheduler transaction is open.

The independent per-org automation flag is disabled when its row is missing or disabled. Chat additionally needs its existing chat flag to use T3. Both workflow and job facades retain the legacy stores for existing IDs. Runtime cards use version IDs so the legacy one-ID review commands can still bind an immutable configuration. The runtime snapshot translates job history, steps, approvals, progress and timing. For runtime job-wide approval previews, only the exact prepared operation is eligible. An edited prepared action becomes a new draft. `saveCompiled` edits the full Plan when the old sequential form cannot represent it. Write operations with unresolved destination scopes require review.

## Backfill and migration assumptions

Run against consistent **local snapshot copies** of PostgreSQL and SQLite with the Phase 5 migration installed and the relevant org's verified tool catalog populated. Provide the database URL through `RUNTIME_SUPABASE_URL`. The CLI accepts only loopback PostgreSQL without connection overrides. The SQLite connection is read-only. The authority JSON supplies the initiating user, org, verified grants, scopes and limits. Use the source member's identity and bound account IDs. An example invocation with placeholders is `npm run runtime:automation-backfill -- --org <org-uuid> --user <user-uuid> --sqlite <snapshot-file> --authority <authority-json>`. The default mode prints disposition counts. An explicit `--apply` imports rows transactionally; it never starts a worker or activates a workflow.

| Authoritative source | Handling |
| --- | --- |
| SQLite `wf_definitions`, `wf_versions`, `wf_triggers`, `wf_authorizations` | Preserve owner, source version, schedule/timezone and source binding. Convert compatible sequential definitions into inactive versioned drafts. Preserve authorization history for review. |
| SQLite `wf_runs`, `wf_step_runs`, `wf_inputs`, `wf_agent_steps`, `wf_agent_state`, `wf_approvals`, `wf_notifications`, `wf_audit` | Snapshot owner-scoped history or join through its owned run. A confirmed, successful write can create a historical receipt. Failed or dispatched writes with insufficient evidence remain unknown. |
| SQLite `wf_processed_records`, `wf_processed_actions`, `app_tool_executions` | Preserve record/action fingerprints and execution identities. Retain a tombstone when confirmation is missing. Older app tool claims can lack a tool or account identity. |
| Supabase `ai_jobs`, `ai_job_steps`, `ai_job_events`, `ai_job_effects`, `ai_job_batch_items` | Preserve job schedules, ownership, steps, batch identities, historical outcomes and deduplication fingerprints. The source job's actual schedule and trigger binding take precedence over a manual default inside its definition. |
| Supabase `ai_job_trigger_sources`, `ai_job_approval_grants`, `ai_job_approval_uses` | Join source and use rows through the owned job. Preserve old grants as history. Activation requires a new runtime review. |
| SQLite `wf_events`; Supabase foundation `workflows`, `tasks`, `task_runs` | The SQLite delivery-ID table lacks tenant/owner attribution. Foundation workflows describe the older task pipeline and do not identify a private saved automation owner. Neither is attributed to an individual during this migration. Keep the original stores available. |

Stable import identity includes org, owner, source table and source primary key. A duplicate snapshot produces no duplicate receipt or draft. A changed digest at the same identity stops the import for review. Separate source records remain separately attributable even when they describe the same historical operation. Agent-mode definitions, unsupported references, automatic legacy authorizations, explicit read approvals, textual completion criteria and unsupported conditional/processing steps return `needs_recompilation`. Source history is auditable in `rt_automation_imports`; historical effect carriers are terminal. This command does not resume legacy in-flight runs or transfer their authority.

## Railway operation

Use separate long-running services from the same revision. The chat service starts with `npm run runtime:chat-worker`. The automation service starts with `npm run runtime:automation-worker` and performs both scheduler polling and worker execution. The web service continues serving the existing API and webhook endpoints. Neither worker is part of the web build command.

Each worker needs the server-side Supabase configuration, `RUNTIME_DATABASE_URL` for a login permitted to assume `rt_worker`, a configured routing/budget policy, and the server-side provider configuration appropriate to the connected accounts. Webhook verification requires `COMPOSIO_WEBHOOK_SECRET`. Existing permission and account services also need the same authoritative application data as the web service. Separate Railway services need a consistent topology for the legacy SQLite-backed data; this change does not establish volume sharing. The service-role directory exposes candidate identities; execution binds the initiating member. Graceful shutdown stops polling. Unfinished runs can be reclaimed after lease expiry. No service was started on Railway.

## Changed files

| File | Responsibility |
| --- | --- |
| `package.json` | Worker and backfill commands. |
| `supabase/migrations/202612120007_runtime_v2_automations.sql` | Owner policies, version pointers, triggers, reviews, recurring approvals, import audit, directory and allowance functions. |
| `src/lib/runtime/automations/compiler.ts` | Compilation, fingerprinting, version storage, lifecycle and recurring approval. |
| `src/lib/runtime/automations/runs.ts` | Occurrence admission, manual runs, event binding, run revalidation and deterministic execution. |
| `src/lib/runtime/automations/control.ts` | Fenced metered proposal and repair operations. |
| `src/lib/runtime/automations/registration.ts` | Durable and metered registration of reviewed provider sources. |
| `src/lib/runtime/automations/webhook.ts` | Offline signature verification and typed provider delivery identity. |
| `src/lib/runtime/automations/legacy.ts` | Sequential definition conversion and card projection. |
| `src/lib/runtime/automations/backfill.ts` | Tenant-scoped dry-run, history, tombstones and version mapping. |
| `src/lib/runtime/automations/snapshot.ts` | Owner-scoped API projections and operational accounting. |
| `src/lib/runtime/automations/http.ts` | Feature selection, workflow and job command handling. |
| `src/lib/runtime/alex/agent.ts` | T3 compilation and draft review event. |
| `src/lib/runtime/alex/planner.ts` | Structured creation and repair using the Phase 3 gateway. |
| `src/lib/runtime/alex/live.ts` | Automation authority, limits and run-scoped reply evidence. |
| `src/lib/runtime/plan.ts`, `src/lib/runtime/validator.ts`, `src/lib/runtime/executor.ts` | Schema, validation and execution of typed event input. |
| `src/app/api/chat/tool-approval/route.ts` | Exact-version activation from chat review. |
| `src/app/api/workflows/route.ts`, `src/app/api/jobs/route.ts` | Feature-gated compatibility facades. |
| `src/app/api/workflows/webhook/route.ts` | Signed routing into runtime or existing webhook handlers. |
| `scripts/runtime-automation-worker.ts` | Polling, target claims, heartbeat and shutdown. |
| `scripts/runtime-automation-backfill.ts` | Read-only snapshot extraction and explicit local apply. |
| `tests/runtime/harness.ts` | Migration and pre-existing entitlement fixtures. |
| `tests/runtime/automations.test.ts` | Phase 5 acceptance and recovery fixtures. |
| `tests/runtime/integration/postgres.test.ts` | Local Supabase peer-isolation test. |
| `docs/runtime-v2-phase-5.md` | Migration assumptions, operations and verification record. |

## Named acceptance and regression tests

The Phase 5 tests use fresh PGlite databases, fake tool and gateway responses and local signature fixtures.

- A13: 100 scheduled occurrences produce 100 distinct verified runs, no duplicate fires and zero model calls
- Alex T3 compiles a valid immutable automation for review without executing it
- Versions are immutable; editing pins in-flight runs and modified scopes require renewed approval
- Compiled multi-application bindings execute without replanning; recurring writes get distinct effect identities
- Verified event intake deduplicates redelivery, rejects cross-tenant/malformed events, and treats event bindings as data
- Invalid webhook signatures and stale timestamps are rejected by the offline SDK boundary
- DST gaps and folds use the existing IANA wall clock scheduler
- Missed fires coalesce, overlaps skip, scheduler interruption rolls back the occurrence and worker restart resumes
- Schema drift blocks dispatch; workflow repair cannot widen reviewed scopes, tools or limits
- Backfill dry-run makes no writes or calls; repeated import preserves tombstones once; flags default off
- Workflow cards, job history, accounting and progress retain their API fields
- Expired connections resume a pinned execution without repeating its completed write
- Budget exhaustion preserves verified partial results and prevents additional dispatch
- Compatible legacy definitions import as inactive drafts; agent definitions require review and historical successes retain their receipt
- A repair proposes one metered draft and leaves the active and failed versions pinned
- Event registration reserves and meters each provider dispatch and never repeats an uncertain subscription
- A workspace peer cannot inspect or activate private workflow versions, approvals or trigger events
- Explicit recurring approval runs exact literal writes twice and does not authorize changed arguments

The dedicated Supabase suite also contains **Phase 5 RLS protects a workflow owner's definitions, reviews and trigger history from a workspace peer**.

## Verification and outstanding blockers

| Command | Local result |
| --- | --- |
| `npm.cmd run typecheck` | Exit 0. TypeScript completed without diagnostics. |
| `npm.cmd run test:runtime` | Exit 0. 95 passed, 0 failed, 0 skipped in 119.812 seconds. This includes the original 77 and all 18 Phase 5 tests. |
| `npm.cmd run test:runtime:golden` | Exit 0. 22 passed, 0 failed, 0 skipped in 118.893 seconds. These fixtures also run within the runtime suite. |
| `npm.cmd run build` | The final checkout compiled and generated 31 of 31 pages, then Next.js exited 1 with its security advisory. The identical retry exited 0 with the advisory visible, compiled in 14.9 seconds and generated all 31 pages. |
| `git diff --check` | Exit 0. Git reported working-copy LF/CRLF conversion warnings on Windows. |
| `git diff --cached --check` | Exit 0 across all 27 changed files, including new files. |
| `npm.cmd run test:runtime:rls` | Unavailable. No migrated local Supabase URL, Supabase CLI, Docker CLI or listener on the default local Supabase database port. The same-workspace peer test did pass in PGlite using the worker role. |

An earlier targeted `node --import tsx --test tests/runtime/automations.test.ts` run exposed a fixture that attempted to update the append-only routing policy. The corrected test publishes a new policy version and verifies the preserved receipt after exhaustion. The final gates above include that correction.

The gated automated tests establish behavior with controlled plans, schemas, responses and failures. They do not measure willingness to pay, real-model planning quality, provider availability or production reliability. Payload validation and facade projections were tested below the authenticated HTTP layer. If a grant disappears during preflight without an explicit expired-auth response, the run blocks for permission review. Live trigger creation, real account expiry, Railway restart behavior, production-shaped SQLite/PostgreSQL backfill, browser end-to-end interactions, and simultaneous scheduler connections against ordinary PostgreSQL remain unverified. The PGlite harness stubs the pre-existing capacity function and uses a test plan for allowances. PostgreSQL billing entitlements and service-role privileges still require a migrated staging environment.

A registration interrupted after dispatch can require human reconciliation. Global SQLite event history needs an ownership mapping before it can be imported. Cutover and drain of the old engines remain future work. The Next.js 16.4.3 security advisory is outstanding. No live credentials or paid provider operations were used for validation.
