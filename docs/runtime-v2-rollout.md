# Runtime v2 rollout and rollback

## Test this checkout first

On `runtime-v2-phase-6-7`, run these from the repository root. Node 24, the lockfile dependencies and an actual browser are needed for the full verification. The first command exercises Alex with synthetic accounts, tools and model responses. It prints per-task results and needs no credentials.

```powershell
npm.cmd run test:runtime:golden
node --import tsx --test --test-name-pattern="Disabled flags preserve legacy ingress|Shadow planning meters|Scoped recurring writes|delivery held during rollback" tests/runtime/automations.test.ts
```

To exercise actual SQL permissions, separate connections, a browser and a reverse proxy on this Windows checkout, use the disposable database procedure below. Opening the normal website still selects the installed organization's configured path. The automated tests never turn on a customer flag.

## Scope and security patch

Branch base `6ef3be58c9e9756e7cc5c48d575a0a28bf315b58` is the reviewed Phase 5 commit. Local commit `4ff083d` pins Next.js to 16.4.6. The advisory covers 16.4.3 and names 16.4.5 as the first patched release on this line. Local commit `36054cc` updates the previously flagged transitive packages cross-spawn and ws. The security changes used the published packages and the normal lockfile. [GitHub advisory](https://github.com/advisories/GHSA-mfr8-8qww-v76h) · [Next.js release](https://github.com/vercel/next.js/releases/tag/v16.4.6)

The shared admission check is mandatory on the legacy and v2 chat, workflow and job business-write paths and on trigger registration. A database outage therefore stops dispatch. Apply the migration and validate the database login **before** starting this version even for a legacy-only cohort. The deployment preserves the website, existing subscription terms and Stripe configuration.

## Reproduce the isolated database

Use an empty local database. The dedicated suite creates synthetic tenants, records and credentials. Some committed rows must survive between independent sessions and are intentionally retained in the disposable cluster. Keep the database URL off the command line.

* **Supabase CLI with Docker.** In a disposable checkout with Docker available, use `npm run supabase:start`. On a fresh unlinked local stack, confirm every migration through `202612120008_runtime_v2_rollout.sql` is applied. Set `RUNTIME_SUPABASE_URL` to that stack's loopback PostgreSQL URL. Run `npm run test:runtime:rls`. Use installed Chromium or set `RUNTIME_TEST_BROWSER` to a local Chromium-family executable.
* **Windows database lab used here.** Provide PostgreSQL 17 binaries including pgcrypto, initdb, pg_ctl and psql. Use the two init scripts from the pinned Supabase repository. The launcher checks SHA-256, creates a uniquely named SCRAM cluster on 127.0.0.1, loads the genuine Supabase initial schema and auth roles, adds the GoTrue email-confirmation timestamp needed by this repository, then applies all 40 repository migrations. Billing catalog, functions, policies and reservation triggers come from those migrations. The launcher runs the complete dedicated suite, stops the database and removes its temporary password file. It leaves synthetic cluster files in the operation's temporary directory. [Pinned Supabase SQL](https://github.com/supabase/postgres/tree/f401c5198dbb5cf12188fe274af78d5ea40394ac/migrations/db/init-scripts)

```powershell
$lab = Join-Path $env:TEMP 'auvantra-pg17-rollout'
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/runtime-postgres-lab.ps1 -PgBin "$lab/pgsql/bin" -SchemaDirectory "$lab"
```

The pinned files are `00000000000000-initial-schema.sql` and `00000000000001-auth-schema.sql`. The lab uses actual PostgreSQL sessions, Supabase JWT subjects, roles and RLS. Subsequent staging checks must exercise GoTrue, PostgREST, provider-facing network paths and the authenticated app together.

## Deployment preparation

Use the existing Railway Dockerfile production target, health path `/health`, one replica, and a persistent volume mounted at `/data`. The backend entrypoint drops root privileges before Node starts. Keep the web process, existing legacy worker, chat worker and automation worker in **one supervised service**. Separate services with their own SQLite volumes would see different permission and execution records. The supervisor takes a session advisory lock per database before launching children. Coordinate termination of the previous deployment before transferring the volume, especially when upgrading an older binary without this lock.

* Set `AUVANTRA_RUNTIME_ROLE=backend`, `AGENTOS_DATA_DIR=/data`, and a dedicated `RUNTIME_DATABASE_URL`. Use direct PostgreSQL or session pooling for the supervisor lock. Configure transport encryption for remote staging. The database login must have NOINHERIT, permission to assume `rt_worker`, and no administrative, service-role, rollout-operator or RLS bypass privileges. The member adapter uses transactions, `SET LOCAL ROLE`, and verified member identity. Never give this login to the browser.
* Start with the existing backend settings in `deploy/railway.env.example`. Keep Supabase publishable and service-role keys separate. The existing service-role client discovers candidate work and checks existing entitlements. Provider secrets, webhook secret, app origin and the existing legacy provider settings come from the service environment. `npm run runtime:gateway:validate -- docs/runtime-v2-gateway.example.json` checks syntax offline. Install and validate an operator-reviewed routing configuration for the staging tenant before paid generation.
* `AUVANTRA_RUNTIME_WORKERS=1` starts the processes used by `runtime:chat-worker` and `runtime:automation-worker` through the supervisor. This is distinct from enabling a tenant. The examples default to 0. With live workers configured, supply `OPENROUTER_API_KEY`, `COMPOSIO_API_KEY` and `COMPOSIO_WEBHOOK_SECRET` server-side. Each member pool permits six connections per process. Allow for web, legacy worker and both runtime workers, one separate supervisor session, reporting and migration headroom.
* `SIGTERM` stops new polling and forwards termination to every child. The existing supervisor gives children 150 seconds before hard termination. Keep the platform drain window consistent. A child exit or lost singleton connection stops the service so Railway can restart the group. Health checks include legacy health, database reachability and, when enabled, two runtime poll/lease heartbeats. A heartbeat older than 180 seconds fails health.
* On isolated staging, restart the whole group during a fake write, run two competing supervisors, and verify the second cannot acquire the volume lock. Open an authenticated chat, interrupt the browser stream and reconnect with `Last-Event-ID`. Verify persisted cursor order through the real deployment proxy. Local verification used Chromium-based Edge, Node HTTP sockets, a streaming reverse proxy, the actual runtime stream and PostgreSQL.

## Migration rehearsal

1. Stop writers to the rehearsal sources or take coordinated PostgreSQL and SQLite backups. Use SQLite's backup facility or a consistent checkpointed copy including its WAL. Preserve the pair, snapshot time, migration revision, checksum and operator identity. Import into local scratch databases. Keep the service stopped while staging the backfill.
2. Export reviewed authority per tenant and initiating user, including immutable account IDs, scopes, tool versions and schemas. Run the commands separately for each owner. Investigate missing or conflicting identities and incomplete source coverage before cutover. Global SQLite delivery markers can lack any attribution. An operator must resolve them or exclude that source. A digest match proves consistency with the supplied snapshot only.
3. Run the backfill in default dry-run mode, then explicitly apply to the disposable copy. Repeat apply, then run read-only verification. Compare definition/version ownership, schedule and timezone, account bindings, authorizations, paid allowances, event keys, receipts and unknown tombstones. Confirm no new workflow activated and no dispatch was recorded.

```sh
npm run runtime:automation-backfill -- --org ORG --user USER --sqlite SNAPSHOT --authority AUTHORITY_JSON
npm run runtime:automation-backfill -- --org ORG --user USER --sqlite SNAPSHOT --authority AUTHORITY_JSON --apply
npm run runtime:automation-backfill -- --org ORG --user USER --sqlite SNAPSHOT --authority AUTHORITY_JSON --verify
```

4. Reconcile the reported unattributed deliveries and effects requiring identity review. Existing jobs and workflow runs keep their original engine. Legacy effects whose account, action or operation identity cannot be proven remain historical evidence. Agent-mode definitions require recompilation and review. Align the imported and legacy next occurrence and compare timezones before transferring schedules. Interval advancement uses its saved occurrence as the anchor. Missed intervals coalesce and overlaps follow the existing Phase 5 skip policy.
5. Drain pre-boundary workers before starting either engine with the new binary. An old process that predates PostgreSQL admission cannot participate in fencing. Keep the same authoritative PostgreSQL database and SQLite volume throughout rollback. Reverting to a binary without the shared boundary requires an offline drain, reconciliation and a separate operator decision.

## Feature flags, canaries and rollback

`rt_chat_flags` and `rt_automation_flags` retain Phase 4/5 limits and worker discovery. Provision these first. With no `rt_rollout` row, existing Phase 4/5 selection is preserved, including disabled defaults. A rollout row controls admission of new chat, automations and shadow generation. Keep the older capability flags available while draining existing owners. Flag mutations write an immutable before/after record with the session login. Use individual operator logins. The runtime login has no flag mutation grant.

The following is a **staging transaction template**. Bind the UUID as a parameter. Use zero flags when preparing the row. Require a named operator to authorize each subsequent change and record it with the evidence packet.

```sql
begin;
set local role rt_rollout_operator;
insert into public.rt_rollout(org_id) values ($1) on conflict do nothing;
commit;
```

| Stage | Entry and operator checks |
| --- | --- |
| Local simulation | All automated gates below pass. Arbitrary writes, missing receipts, expired leases and unaffordable dispatches remain blocked. |
| Isolated staging | Restore a synthetic or approved sanitized snapshot. Complete a dry run, repeatable import, owner comparison, real entitlement checks and rollback rehearsal. Confirm the deployed proxy, service credentials, restart behavior and volume identity. |
| Sponsored shadow | Obtain separate spending authorization and approve a reviewed monthly `shadow_cap` in integer USD micros. Then set `shadow=true` for one internal staging org. Compare scoped capabilities and genuine provider-reported cost. |
| Internal interactive canary | Authorize `chat=true` for one designated test workspace. Verify ordinary conversation, safe retrieval, consent and rollback. Actual external writes require separate approval and dedicated test accounts. |
| Automation canary | After source reconciliation, authorize `automations=true` for one workspace. Observe an entire schedule cycle, duplicate delivery, paused approval and worker restart. Recheck actual source and destination totals with the account owner. |
| Customer rollout | Requires explicit owner authorization, a representative traffic baseline, real model quality review, validated economics and a rehearsed rollback. This phase grants no production approval. |

For a normal rollback set `chat=false, automations=false, shadow=false` for the tenant. Keep both consumers alive to drain pinned runs. An admitted request remains with the engine that owns it. Each dispatched write has a PostgreSQL tombstone before external I/O and only confirmed receipts settle it. An expired worker cannot confirm a late receipt. A crash in that interval may require reconciliation even if the provider never received the request. A new scheduled instant has a separate identity. Authenticated deliveries for an active v2 trigger received during a rollout pause are held on their exact trigger and version. Resume once that version is active and routing permits it. An edited or archived version with held deliveries requires operator review.

For an emergency stop set `halted=true, shadow=false`. The org lock orders committed stops against subsequent admissions. Operations already admitted may still finish. Keep their receipts, deduplication identities and reservations. Inspect queue, outstanding provider charges and uncertain writes before lifting the stop. An operator with independent provider evidence may call `rt_reconcile_write(org, user, execution_key, operation_key, outcome, evidence_hash)`. Only a verified `not_applied` outcome permits another write by the original owner. Separately reconcile the Phase 2 effect and Phase 3 billing record using their existing evidence procedures. Resume by clearing `halted` with the intended routing flags.

## Shadow, evaluation and operational evidence

The shadow path runs after an authorized legacy request and generates a plan only. It uses the metered planner. Its persisted evaluation contains capability names, validity, estimated execution cost and comparison status. A match compares verified tool names and does not certify semantic equivalence. Sponsored model charges have a separate spend cohort and zero customer work credits. SQL rejects sponsored tool reservations and effect inserts. An interrupted shadow run releases only never-dispatched reservations and retains unknown charges.

The opt-in evaluation runner accepts exactly `--authorize-live-model --cap-micros POSITIVE_INTEGER`. The operator supplies an isolated output directory (`RUNTIME_EVAL_DIRECTORY`), reviewed policy JSON (`RUNTIME_EVAL_POLICY`, the policy object) and a dedicated OpenRouter key. Review model/endpoint ceilings, fees and available provider credit before authorization. Each invocation creates a separate durable synthetic database and budget. Never relaunch an uncertain batch as a continuation of the old budget. Tools are simulated. The suite covers conversation, follow-up, pagination, calculations, collection creation, dependencies, ambiguity, automation compilation, long context, failures and hostile returned data. It prints task success, plan validity, clarification signals, requests, completion accuracy, elapsed time and reported cost where available. Conversational quality needs independent human review. The scripted golden suite measures orchestration.

Set `RUNTIME_REPORT_DATABASE_URL` to an observer connection that can execute `rt_operational_report()`. Run `npm run runtime:report`. The aggregate-only `rt_observer` role needs no raw receipts or prompts. For contribution margin, use the existing `npm run runtime:margin -- statement.json` with its separate authorized finance connection, actual billable usage and reconciled statement. Include sponsored/free consumption, allocated infrastructure, payment fees and credit purchases. The target is 85%. Actual margin is unknown here.

Suggested initial staging pause thresholds, subject to approval against a measured baseline:

* Stop admissions immediately on one verified duplicate, unauthorized write, cross-tenant disclosure, unfenced dispatch or over-cap reservation.
* Pause expansion and investigate any new uncertain write, unexplained charge or held delivery. Keep its identity until independently reconciled. Duplicate candidates with identical arguments require inspection because distinct approved items can be legitimate.
* Over at least 100 comparable requests, investigate a completion drop of 5 percentage points, failure rate above 2%, p95 execution latency above twice baseline or p95 first streamed event above 5 seconds. Compare equivalent classes, traffic and task sizes. The first-event measurement is server stream emission. Measure the edge-to-browser delay separately.
* Investigate queue growth over five consecutive minutes, repeated lease recovery, unhealthy workers, exhausted shadow funds or unreconciled costs. Halt expansion until the on-call operator explains the discrepancy. Zero observed failures in a local suite cannot establish an incident rate.

## Acceptance evidence and outstanding checks

The PostgreSQL suite includes named tests for worker contention, private peer access, budget and ownership contention with lease fencing, scheduler/approval races, browser cursor replay, snapshot verification and operator privileges. Runtime tests cover scoped recurring approval, shadow cost isolation and effect denial, live-evaluation CLI authorization, legacy selection and uncertain-write rollback, and held delivery recovery. The Phase 1–5 tests continue to exercise worker restart, repeated scheduled occurrences, exact approval hashes, webhook authentication, budget exhaustion and unknown outcomes.

Recurring dynamic writes are limited to reviewed concrete operations. A grant pins version, node, tool, account, destination fields and full argument hashes, has a cap of 100 actions and expires within 30 days. At most 32 payloads can be enumerated. Sensitive actions, unknown metadata, broader argument shapes, or an exhausted grant still require per-run review. The supervisor and database admission layer are the compatibility changes to legacy infrastructure. No additional execution engine was introduced.

The dedicated suite verified the database layer of Supabase locally. Full hosted Supabase services, actual Railway startup/failover, native mobile/browser variants, production-shaped traffic volume, real customer snapshot attribution, live Composio/OpenRouter responses, Stripe, actual intelligence and realized margins remain outside the observed results. Test accounts and separate spending authorization are required for any later live evaluation. No production flags, services, databases or paid APIs were used.
## Command record

Verified on the Windows workstation with loopback PostgreSQL 17.7. Test counts from separately invoked suites overlap.

| Command | Observed result |
| --- | --- |
| `npm.cmd install --save-exact next@16.4.6 --no-fund` | Installed the official patched release and updated the lockfile. |
| `npm.cmd audit fix --no-fund` followed by `npm.cmd audit` | Updated cross-spawn and ws. Final audit exited 0 with zero known vulnerabilities. |
| `npm.cmd run typecheck` | Exit 0. |
| `npm.cmd run build` | Exit 0. Next.js 16.4.6 compiled, typechecked, generated static pages and produced the route manifest. |
| `npm.cmd test` | Exit 0, 12 passed. |
| `npm.cmd run test:runtime` | Exit 0, 101 passed, zero failed or skipped. Includes the 95 baseline tests. |
| `npm.cmd run test:runtime:golden` | Exit 0, 22 passed, zero failed or skipped. Scripted model and integration behavior. |
| `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/runtime-postgres-lab.ps1 -PgBin "$env:TEMP/auvantra-pg17-rollout/pgsql/bin" -SchemaDirectory "$env:TEMP/auvantra-pg17-rollout"` | Exit 0. Applied every migration, ran `npm.cmd run test:runtime:rls` with 9 passed, zero failed or skipped, then stopped the cluster. |
| `npm.cmd run runtime:gateway:validate -- docs/runtime-v2-gateway.example.json` | Exit 0. Validated example policy version 1, pricing version `example-only`. |
| `npm.cmd run runtime:eval:live` | Expected exit 1. Missing spending authorization and cap prevented startup. No paid invocation ran. |
| `git diff --check` and `git diff --cached --check` | Exit 0. Git reported normal Windows line-ending conversion notices. |

The real database initially rejected a two-member free-plan fixture. The test now uses an active synthetic paid subscription created through the existing entitlement schema. During development an invalid SQL function delimiter and an undefined trigger binding were caught by the test and build gates and corrected before the passing runs.

### Named additions

* Emergency stop after reservation prevents dispatch and releases unused work credits
* Scoped recurring writes require an approved destination, concrete arguments and remaining uses
* Shadow planning meters its own budget, redacts outputs and cannot dispatch effects
* Live evaluation requires explicit authorization and a positive integer hard cap
* Disabled flags preserve legacy ingress and rollback keeps the execution owner and uncertain-write tombstone
* A signed delivery held during rollback resumes once through its original workflow version
* PostgreSQL serializes competing spend and write owners, preserves uncertain writes on rollback and fences expired leases
* PostgreSQL schedulers, legacy ownership and simultaneous approval decisions admit one occurrence
* Browser reconnect through a streaming reverse proxy receives every committed cursor once
* Snapshot backfill dry-run, repeated apply and verification preserve ownership, approvals and tombstones
* Rollout operators, aggregate observers and member workers have separate privileges

### Implementation map and residual limitations

| Area | Files |
| --- | --- |
| Dependency pins, runnable commands and sample backend environment | `package.json`, `package-lock.json`, `deploy/railway.env.example` |
| Ownership, rollout flags, audit, constrained grants, aggregate reporting, sponsored billing, held events | `supabase/migrations/202612120008_runtime_v2_rollout.sql`, `src/lib/runtime/ownership.ts`, `src/lib/runtime/member-db.ts`, `src/lib/runtime/gateway/{accounting,chat}.ts`, `src/lib/runtime/dispatch.ts` |
| Legacy and v2 admission | `src/app/api/chat/route.ts`, `src/app/api/jobs/route.ts`, `src/app/api/workflows/route.ts`, `src/app/api/workflows/webhook/route.ts`, `src/lib/chat-tool-services.ts`, `src/lib/integration-execution.ts`, `src/lib/jobs/{engine,scheduler,services}.ts`, `src/lib/workflows/{engine,services,store}.ts` |
| Interactive context, shadows and streaming | `src/lib/runtime/shadow.ts`, `src/lib/runtime/alex/{http,live,turns}.ts` |
| Compiled automation facades and migration | `src/lib/runtime/automations/{backfill,compiler,http,registration,runs}.ts`, `scripts/runtime-automation-backfill.ts` |
| Supervision, health and reports | `scripts/start-production.mjs`, `scripts/runtime-chat-worker.ts`, `scripts/runtime-automation-worker.ts`, `src/app/health/route.ts`, `scripts/runtime-report.ts` |
| Evaluations and verification | `scripts/runtime-live-eval.ts`, `src/lib/runtime/eval-options.ts`, `scripts/runtime-postgres-lab.ps1`, `tests/runtime/{harness,automations.test,gateway.test}.ts`, `tests/runtime/integration/{postgres.test,proxy,snapshot}.ts`, this runbook |

The shared tombstone is an admission record. Independent provider evidence is necessary to distinguish a crash immediately before send from a lost successful response. Global historic markers cannot identify the original tenant. Changing a registered source for the same account and event type requires deliberate provider reconciliation. Shadow capability comparison omits tool arguments to avoid duplicating private payloads. Worker queue metrics count runtime executions, while legacy SQLite and provider-side activity outside the instrumented facades require separate observations. The worker identity is a trusted backend role that performs org-wide admission and accounting. Authenticated users and the operational observer cannot assume it. The disposable tests cover real database races and browser event delivery. Production credential rotation, host failure, restored-volume behavior and closed-period margin still need operator evidence.
