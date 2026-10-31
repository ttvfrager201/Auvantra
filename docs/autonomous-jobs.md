# Autonomous AI jobs

## User experience

`/dashboard/workflows` now defaults to AI Jobs: describe an objective, choose an employee and Review or Autopilot, and press Start. Once, daily, weekly and supported app-event timing are available. The dark/purple interface shows persisted activity and exact proposed changes, with Approve, Edit and Reject. Editing invalidates the prior approval hash; approval resumes the saved action automatically. Tool identifiers, receipts, schemas and the existing workflow editor are in Advanced. The original SQLite workflows and pending approvals are retained.

The default Start path does not call the old workflow proposal builder or require manual steps. It saves the objective and permitted connected-account boundary; Gemini chooses the next executable operation at runtime.

## Runtime and shared services

- `src/lib/jobs/schema.ts`, `definition.ts`, `connections.ts`: validated job input, explicit scope confirmation, connected-account/employee boundaries and bounded budgets.
- `src/lib/jobs/engine.ts`: one bounded Observe → Plan → Act → Verify operation per durable lease. Decisions, proposed actions, structured processing outputs and actual provider receipts survive restarts. Irrelevant or failed reads are persisted observations for replanning. Completion requires successful tool receipts and a separate structured Gemini coverage check.
- `src/lib/jobs/services.ts`: reuses the existing Gemini/Composio adapter and discovers real tool metadata. The planner receives the actual catalog, employee IDs, execution mode and permitted scopes. Tool parameters are prepared separately against the selected tool's actual Composio input schema, rather than guessed by the planner.
- `src/lib/jobs/context.ts`: bounded model context preserves identifiers, content previews and pagination cursors. Complete bounded receipts remain in the database; compacted model views are explicitly marked partial. Semantic processing must select smaller content fields when input exceeds its budget.
- `src/lib/jobs/store.ts`, `scheduler.ts`: asynchronous Supabase storage, transactional state transitions, scheduling and deduplicated provider-event enqueueing.
- `src/app/api/jobs/route.ts`: authenticated owner-only Start, scope discovery, status, controls and edited approval endpoints. Origin, membership, employee, account and permission checks remain server-side.
- `scripts/workflow-worker.ts`: executes both existing workflows and new Postgres jobs. Startup records a source fingerprint; the existing local heartbeat remains intact.

Existing Google Gemini configuration, managed model routing and project-level quota scheduling are unchanged. Meter callbacks now support awaited durable Postgres budget charges before model requests. No new NLP provider or paid service was added. Composio transport retries for external actions remain disabled.

`src/lib/workflows/tool-contract.ts` now rejects unrecognized top-level input fields when a tool describes a fixed property set, even when its schema omits `additionalProperties:false`. Explicit free-form schemas remain supported. This prevents a guessed `body` parameter from being approved for a tool that actually expects `message_body`. Parameter descriptions' conditional requirements are also supplied to Gemini. Outgoing grade replies must have an explicit recipient derived from the verified source before approval.

## Database migration and isolation

`supabase/migrations/202610300001_autonomous_jobs.sql` was tested locally and applied to the connected Supabase project after CLI login. The linked project was checked against the app's configured Supabase URL. Migration history records version `202610300001` as applied.

New tables:

- `ai_jobs`: objective, immutable account/scope definition, budgets/counters, pending action/review state, lease, schedule and continuation state.
- `ai_job_steps`: actual selected operations, prepared arguments, structured outputs, invocation evidence, errors and dispatch tokens.
- `ai_job_events`: concise persisted activity.
- `ai_job_effects`: unique action/source reservations across jobs and retries.
- `ai_job_trigger_sources`: exclusive source registration reservations.

RLS restricts browser reads to the owner's own jobs in their workspace. Browser clients have no mutation privileges. Service-only RPCs claim leases with `SKIP LOCKED`, check counters, bind reviews to exact hashes, reserve effects before dispatch, retain late receipts, and apply owner-verified controls. Existing Supabase audit logs record job transitions. Unknown writes are never blindly retried; expired dispatched-write leases become `uncertain`. A paused read or a completed late receipt can resume without repeating the write.

Daily and weekly schedules use the existing validated timezone/DST calculation. Due-run enqueueing is transactional and deduplicated. App events use the existing Composio signature-verifying webhook route plus an exact trigger/account/workspace/user match. Registration uses dynamically discovered event schemas; absent configuration is reported rather than invented.

## Verification

- Combined automated suite with disposable PostgreSQL/PostgREST: **187 passed, zero failures, zero skips**.
- `npm run test:jobs:postgres`: **9 passed**, using real SQL functions and RLS with mocked provider execution. The runner creates and removes its own disposable containers.
- New UI Playwright tests: **3 passed** at 360, 844 and 1440 pixels; objective → Start → source/content review → Edit → Approve was exercised without external actions.
- TypeScript and production build passed. Existing workflow, Gmail source-evidence, quota scheduling, integration permission and tenant-isolation tests remained passing.
- A live local-state run read a real 90% Gmail message and reached Review. Cloud-state verification read the existing 65% email through the real Composio adapter and current Gemini, and reached the durable review checkpoint. Verification jobs have an external-action budget of zero and were never approved. Superseded verification proposals were cancelled with audit records.

Commands:

```sh
npm test
npm run typecheck
npm run build
npm run test:jobs:postgres       # Docker required; local-only mocked integrations
npm run test:renderer -- tests/renderer/jobs.spec.ts
# Explicit opt-in: real Gmail reads, cloud job state, never approves or sends:
npm run test:jobs:readonly -- --live-reads --cloud-state --exam-grade
```

## Remaining limits

Autopilot retains the existing conservative routine-action allowlist and exact destination scopes. Unfamiliar or high-risk writes require Review even when an account-wide grant allows writing. Model interpretation remains probabilistic; schema validation and verified receipts do not constitute a formal proof that an arbitrary natural-language objective is complete.

Actual sending after approval and live Autopilot sends were not exercised. Provider webhook subscription setup must exist before app-event jobs can receive events; live event subscription and scheduled external-action smoke tests were not performed. Unknown write outcomes require provider reconciliation; the UI deliberately offers no blind retry for them. Job budgets are fixed at Start; increasing an exhausted budget currently means starting a new job, with existing duplicate reservations still enforced.

Job state, evidence, effects and audits are now in Supabase. Existing integration grants and legacy workflows still use SQLite, so the worker must retain the same persistent permission-store volume as the web application. The worker is running in this workspace; it still needs normal process supervision for production uptime. The entire older workflow database was not migrated or deleted. Full authenticated-app browser E2E still needs local Supabase Auth; standalone renderer tests and real Postgres integration tests were run instead.

## Final cloud checkpoint

The final verified cloud job is `36738771-d80e-4d88-a029-1bd0b39181d5`, status `waiting_approval`, with zero external actions. It resumed from its saved state after a validation failure; no job reconstruction was needed. Its prepared action is `GMAIL_REPLY_TO_THREAD`, using the provider's real `message_body` field, explicit recipient `infusion201@gmail.com`, source/thread `1a17ecf619fc9e9d`, and signature disabled. The source receipt contains `My exam grade is 65%` and subject `Exam Grade`.

Prepared content:

> Thank you for sharing your exam grade. Getting a 65% is a starting point, and I believe you have the capability to improve on the next one. Keep working hard and stay focused—you can do this!

Composio's reply schema omits its conditional recipient requirement from the JSON Schema `required` list. The existing mail adapter now binds an omitted recipient only from the exact verified source sender, only when that recipient parameter exists in the actual tool schema. It never overwrites an explicit destination or uses another account/message as evidence. This correction and the unknown-parameter guard were verified by regressions and the live cloud continuation.

The active workspace worker loaded source fingerprint `08a6fb7809294d43`. It polls Supabase for new jobs and retains the legacy worker path. Git changes remain in the working tree. The verification job deliberately has an external-action budget of zero; starting a normal Review job uses the configured nonzero budget and can send only after a matching approval. No verification approval was granted.
