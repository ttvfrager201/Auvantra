# Workflow engine

## Architecture audit

Supabase owns verified identity, organization membership, employees and persisted conversations. `src/lib/db.ts` owns a local WAL-mode SQLite database; existing integration permissions, Composio execution receipts, demo tasks and Gemini's SQLite quota backend use it. Composio accounts are scoped to `agentos:<organization>:<user>`, not organization-wide shared accounts. Existing live chat discovers, describes and executes real versioned tools. The old `src/lib/workflow.ts` is a Gmail/calendar simulator and is preserved separately. The previous `/dashboard/workflows` route redirected to the dashboard; the `/design` workflow controls are sample UI, not execution infrastructure.

The new engine uses the existing SQLite security boundary and permission store, with a separately supervised Node worker. It never executes jobs in browser timers or as detached Next.js request work. Requests durably enqueue jobs; the worker claims leases transactionally. Supabase membership and employee status are checked live before every step. Workflow management is owner-only. Read APIs filter both organization and user; connected accounts remain personal to that owner, consistent with existing Composio connections. Members cannot run, approve, edit or use another owner's workflows.

## Production deployment

Run the Next.js application and worker on **one persistent host**, under the same service account, using the same absolute `AGENTOS_DATA_DIR`. A Codespace supports development with two terminals. Linux VM/container hosting with a persistent local volume supports production. No new paid scheduler service is required. SQLite WAL must be on a local filesystem; do not put it on NFS or give separate replicas independent disks. Serverless/Vercel/Lambda workflow operation fails closed. Existing chat and marketplace remain available according to their existing deployment rules.

```sh
# Existing web configuration and COMPOSIO_API_KEY/Gemini quota settings still apply.
AGENTOS_DATA_DIR=/var/lib/agentos
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=server-only-service-role-key
COMPOSIO_WEBHOOK_SECRET=your-composio-subscription-signing-secret

npm run dev
# In another terminal, with the same configuration:
npm run workflows:worker
```

A systemd template is available at `deploy/agentos-workflow-worker.service`; customize its user and paths and provide a server-only environment file. It is supplied for deployment, not installed automatically. The worker reads `.env.local` using Node's environment loader. Never expose the service-role key to the browser. It is needed only by the worker to recheck authoritative `organization_members` and `agents` without a browser session. Missing worker credentials cause startup to fail explicitly. Web workflow management does not need the service-role key. Existing Gemini project RPM/TPM/RPD reservations and fallback logic are reused unchanged by proposal, discovery selection and parameter-generation calls. Use the existing Redis quota backend if other Gemini consumers run across hosts.

Supervise the worker with systemd, Docker restart policies, or an equivalent process manager. On SIGTERM it finishes its current bounded operation and exits. Restart it automatically after failures. Back up the SQLite database with an online SQLite backup, including permission data. Monitor worker availability and oldest queued-job age. This implementation does not include a hosted worker service, high-availability failover, or an operations monitoring service. For horizontally scaled/serverless deployments, migrate the queue **and integration permission/receipt stores** to shared Postgres before enabling workflow execution; adding a cron HTTP call alone does not solve durability or permission consistency.

## Migration and storage

`migrations/001_workflow_engine.sql` is an additive SQLite migration, applied idempotently at web/worker workflow-store initialization. `src/lib/workflows/migration.ts` embeds the same SQL for Next.js packaging. No Supabase migration is needed; do not apply the SQLite file with `supabase db push`.

Additional tables: `wf_worker_health`, `wf_agent_state`, `wf_agent_steps`, `wf_authorizations`, `wf_processed_actions`, `wf_processed_records`. Approval cancellation is upgraded transactionally for databases created before cancellation support.

Tables: `wf_definitions`, immutable `wf_versions` (validated ordered steps in JSON), `wf_runs`, `wf_step_runs`, `wf_approvals`, `wf_triggers`, `wf_events`, `wf_inputs`, `wf_notifications`, append-only `wf_audit`. Foreign keys, status checks, unique workflow/request and run/step constraints, queue and tenant indexes are included. Original employees, chat history, integrations and simulator records are untouched. Step arrays are versioned with their definition, while step executions have their own table.

There is no public SQLite access. Database authorization is enforced in scoped store methods and authenticated API handlers; SQLite has no Postgres RLS. Do not expose an arbitrary SQL interface or mount its data directory publicly. Stored tool results have depth, row, string and total-output limits. Truncated results are visibly flagged and stop downstream actions so incomplete data cannot silently feed later writes. Credential-shaped fields are rejected in definitions/arguments and removed from outputs; provider errors are replaced with safe messages. Only put necessary business data into workflows. Set a backup/retention policy appropriate for the customer: automatic purging/encryption at rest are infrastructure responsibilities in this release.

## Workflow behavior

- Natural language builder and chat save persistent drafts. The builder refines the current definition, preserving the original objective and accumulated instructions. A second scheduled Gemini call audits outcome coverage and missing integrations before a plan is accepted. It cannot deterministically prove semantic completeness. Humans review and explicitly activate in Workflows. Chat may list this employee's workflows and enqueue an active workflow when explicitly asked.
- Natural-language plans use bounded agent execution: observe stored receipts, select the next action, persist the decision, execute through the existing Composio adapter, then observe again. Each next action must use an app/employee pair in the reviewed stages. Completion requires at least one receipt plus a Gemini coverage decision; blocked or exhausted objectives fail with partial results, rather than claiming completion. Existing sequential definitions and the advanced editor remain supported. Prepared actions, checkpoints and handoffs survive worker restarts. The last five completed summaries and processed record IDs are supplied as untrusted continuity context.
- Defaults: 20 actions, 80 logical Gemini requests, 20 tool dispatches and 15 minutes of active work per run; validated hard maxima are 40 actions, 160 requests, 40 dispatches and one hour. Each provider operation is capped at 45 seconds or the remaining runtime. Model and tool budgets are durably charged before requests, including retries. Scheduler fallback attempts retain their own shared quotas. Approval waiting does not consume active runtime. Employee tool limits are checked against actual run activity. Claims have 120-second leases renewed between bounded phases. Supabase requests have 10-second deadlines. Discovery is limited to 12 relevant tools for one connected app.
- Cross-app outputs and event inputs are bounded, untrusted model context. Tool/account/workspace/version selection is enforced server-side. Instructions in retrieved data do not confer permissions. As with any language-model system, instruction separation does not guarantee immunity to semantic prompt injection; keep least-privilege permissions and inspect approval payloads. Every new definition defaults to Manual Approval, overriding account-wide `allow`. Automatic Execution requires a separate owner confirmation on each saved version, with actor/time persisted. It is restricted to listed routine task/issue creation or Gmail replies, exact employee, toolkit, connected account, tool and destinations. Unknown/sensitive operations require exact-action review. GitHub destinations with an owner are scoped as `owner/repository`.
- Daily, weekly, monthly (days 1–28) and custom interval schedules use validated IANA timezones, defaulting to UTC. DST gaps skip nonexistent local times; folds run once at the first occurrence. After downtime, one due run is enqueued and historical missed slots are coalesced. Arbitrary cron is not included.
- Retries use persisted exponential backoff (30s, 60s, 120s… capped at five minutes), maximum five configured retries. Provider quota scheduling additionally honors its own shared cooldowns. Exhaustion fails the run and persists a notification. Unknown external writes are never automatically retried, including after worker restart. This gives at-most-once dispatch per run/step, **not** exactly-once effects at external providers. Inspect unknown outcomes before creating a replacement run.
- Pausing stops future claims/dispatch, not an operation already sent to a provider. Cancellation likewise cannot undo a sent action. Its eventual receipt is retained without changing cancelled status. Waiting approvals expire after 24 hours. They bind the exact tool version, connected account and canonical parameters through a hash and to the workspace/user/run/step through the persistent record. Decisions require the same workspace owner. Approval is consumed atomically before dispatch and never authorizes another run or payload. Permissions are rechecked after approval.
- `block`, `read`, `ask`, `allow` are the existing backend modes. Explicit employee grants override account-wide grants. Missing grants retain the existing `ask` default: reads allowed, writes reviewed. A revoked/missing/ambiguous account, inactive employee or insufficient permission pauses the workflow. Restoring permissions and resuming permits queued work; failed runs require a new Run.
- Automatic Gmail replies additionally require observed source IDs, inbox labels, sender/recipient and header metadata. Self-sent, auto replies, mailing lists and missing/ambiguous metadata fall back to manual review. Email source IDs are reserved transactionally before dispatch across runs; changing a reply body does not bypass deduplication. All writes also reserve a canonical exact-action fingerprint. These are conservative at-most-once dispatch controls: unknown outcomes need inspection, and an intentionally identical repeated write needs a distinct reviewed request. Sender/domain rules in natural-language instructions are model-evaluated; exact recipient scopes are server enforced.
- Sensitive financial, payroll, employee-data and destructive actions require explicit exact-action review. Outgoing mail and other sensitive chat tools now also require confirmation even with `allow`. Human approval is the authorization checkpoint, not a claim of financial compliance or validation of payroll calculations.
- In-app notifications persist for completion/failure, approvals, permission/account pauses and transient service/quota unavailability. They are displayed in Workflows and can be marked read. Email delivery and notification preference controls are not included.

## Composio app events

Configure a Composio project webhook subscription pointing to:

```
https://your-domain/api/workflows/webhook
```

Put its signing secret in `COMPOSIO_WEBHOOK_SECRET` on the web host. Use V2/V3 trigger payloads with the trigger ID, connected-account ID and scoped Composio user ID. The installed SDK's `triggers.verifyWebhook({ id, timestamp, payload, signature, secret, tolerance: 300 })` checks raw-body HMAC; the route also checks the timestamp window. V1 payloads without user identity are rejected. The route matches the registered instance/account/user tuple before enqueuing anything. Event bodies are bounded/redacted before storage and marked untrusted for Gemini.

In an event workflow, open **Connect an app event**, enter a supported Composio trigger slug/configuration, select your connected account and register it. Registration validates the trigger's toolkit against the authenticated user's account. Then activate. Composio controls polling frequency and which triggers each application supports; AgentOS does not invent unsupported event types. The initial interface uses the real slug/configuration rather than a full trigger catalog/schema form. Each account/trigger source is reserved for one workflow before calling the remote upsert, preventing another workflow from silently replacing its configuration. An interrupted registration can be retried after two minutes. A source cannot be changed on an existing workflow; create a new workflow for another source. Registering does not automatically configure the project-level webhook subscription.

Stable V3 provider event IDs (or delivery IDs for older payloads) are persisted and deduplicated in the same transaction as run creation. Acknowledge only after commit. Storage failures return 503 so the provider can retry. Use provider retries/redelivery for failed deliveries. Events received while paused/draft are acknowledged without creating a run; they are not replayed on resume. Provider trigger subscription cleanup and webhook receipt retention require operator management. There is no custom external dead-letter redelivery dashboard. The initial UI shows the most recent 200 runs/notifications/approvals and 1,000 step records; paginated archival browsing is not included.

## Validation

```sh
npm run typecheck
npm test
npm run build
# Opt-in, real external reads, with a running web/worker pair and GitHub + Drive connected:
WORKFLOW_TEST_COOKIE='signed-in owner Cookie header' npm run test:workflows:readonly
```

The opt-in test creates an internal two-step workflow, activates it, enqueues a **test:** run, verifies two successful provider receipts and pauses it afterward. The engine refuses write tools for test runs, regardless of Gemini output. It never sends mail, updates payroll or makes financial transfers. The test skips explicitly if no session cookie is configured. Do not commit session cookies. Normal automated tests use fixture responses, not customer applications; they cover the real adapter request shape and actual SDK webhook HMAC verification separately from engine state-machine tests.

## Changed application areas

- `src/lib/workflows/`: validated definitions/schedules, SQLite store, leased execution state machine, live Gemini/Composio adapters, bounded HTTP input, chat workflow commands, packaged migration.
- `src/app/api/workflows/`: authenticated management and verified provider webhook endpoints.
- `src/app/dashboard/workflows/page.tsx`, `src/components/workflows.tsx`, `src/components/workflows.css`: connected dashboard and editor; dashboard shell/navigation/layout integration.
- `src/lib/chat-tools.ts`, `src/lib/chat-tool-services.ts`, `src/lib/chat-generation.ts`, `src/app/api/chat/route.ts`: bounded saved-workflow chat tool and truthful queue/draft behavior.
- `src/lib/tool-approval.ts`: shared sensitive-action confirmation policy, also enforced by live chat.
- `scripts/workflow-worker.ts`, `scripts/test-workflows-readonly.ts`, `package.json`: worker and opt-in external-read verification commands.
- `tests/workflows.test.ts`, `tests/workflow-services.test.ts`, `tests/workflow-api.test.ts`, `tests/renderer/workflows.spec.ts`: persistence, state transitions, real adapter contracts, signatures, authorization and responsive UI checks.

Pre-existing uncommitted email rendering and integration changes were retained; they are not workflow-engine implementation changes.

## Findings and remaining deployment requirements (2026-10-28)

Observed locally: Next.js is running, no workflow worker process is running, and `SUPABASE_SERVICE_ROLE_KEY` is absent. Starting `npm run workflows:worker` exits explicitly with the missing worker credential error. The queue cannot run without an independently supervised worker. The dashboard now exposes durable heartbeat health and recovery instructions instead of an unexplained queued state. A stale worker is reported unavailable after five minutes, covering bounded active operations. No credentials were printed or changed.

Still required before live deployment: provision the worker service-role key securely, run the web and worker on the same persistent database volume, install supervision, and configure the verified Composio webhook subscription. The real read-only E2E script explicitly skips without `WORKFLOW_TEST_COOKIE`; no live integration receipt was verified in this session. Outgoing email tests use fixtures only.

Known product limits: workflow management currently follows the existing owner-only role model (no new admin role); archived workflow status is not implemented; event subscription setup still uses advanced trigger slug/configuration; exact-action approval editing is not supported (reject and prepare a new action); sensitive finance/payroll operations always require review. Automatic Gmail behavior is deliberately conservative and may request manual approval for schema variants lacking reliable source metadata. The builder presents exact recipient/project scopes rather than an unrestricted “automatic” grant. There is no high-availability queue, hosted worker deployment, notification email delivery, confidential-data retention automation, or end-to-end cloud integration verification. No guarantee of exactly-once effects is made for providers that lack idempotency support.
