# AgentOS workflow upgrade — implementation report

## Result

Core engine and workflow interface upgraded in the existing application. Existing sequential definitions, chat, authentication, Composio accounts and the central two-key Gemini scheduler remain in place. This is not a fully deployed or live-integration-verified release; see operational blockers and limitations below.

## Diagnosed causes

- No workflow worker process is running in the inspected environment. Only Next.js processes are present.
- `SUPABASE_SERVICE_ROLE_KEY` is missing. Starting the worker confirms it exits rather than bypassing live workspace/employee authorization.
- The previous UI showed durable queued runs without a worker availability signal. Added persisted heartbeats and an actionable operational error.
- The previous executor consumed a fixed list, one tool call per step, then declared completion. It could not inspect results and plan remaining work. Added a separate agent execution strategy while retaining sequential definitions.
- Account-wide integration permissions could permit writes without a workflow-level manual policy. Added server-enforced Manual Approval defaults and explicit version-scoped automatic authorization.
- UTC-only schedules did not implement customer DST behavior. Added IANA timezone validation and local-calendar recurrence.

## Changed files in this implementation pass

- `src/lib/workflows/schema.ts`: execution strategies, approval modes, authorization scopes, original objective/instructions, account bindings, budgets, timezone recurrence.
- `src/lib/workflows/engine.ts`: bounded result-driven loop, persisted next actions, completion/blocking reports, per-employee checks, logical request/tool/runtime accounting, lease renewal, approval policy and mail metadata checks.
- `src/lib/workflows/store.ts`: durable decisions, budgets, summaries, continuity, worker health, authorization audit records, exact-action and message-source deduplication, cancellation upgrades, notifications.
- `src/lib/workflows/services.ts`: scheduler-only Gemini planning, coverage audit, conversational refinement, missing-app detection, bounded next-action selection and scoped authorization.
- `src/lib/workflows/policy.ts`: narrow routine-action allowlist and exact employee/account/tool/destination boundaries.
- `src/lib/workflows/mail-policy.ts`: observed inbox source, sender/recipient, automated-message/list/self-sent guards; uncertain metadata requires review.
- `src/lib/workflows/chat.ts`: pin draft connected accounts to the reviewed definition.
- `migrations/001_workflow_engine.sql`, `src/lib/workflows/migration.ts`: additive persistence tables and approval cancellation support.
- `src/app/api/workflows/route.ts`: persisted/refinable drafts, scoped automatic confirmation and account binding.
- `src/components/workflows.tsx`, `src/components/workflows.css`: approval selector, scope confirmation, renewed confirmation after edits, refinement, worker alerts, readable exact approvals, runtime activity and summaries, timezone and advanced strategy controls.
- `scripts/workflow-worker.ts`: worker identity, heartbeat and graceful health cleanup.
- `deploy/agentos-workflow-worker.service`: optional supervision template; not installed on this host.
- `tests/workflows.test.ts`, `tests/workflow-services.test.ts`, `tests/workflow-policy.test.ts`, `tests/renderer/workflows.spec.ts`: execution, approval, quota/meter, planning completeness, missing apps, DST, duplicate effects, migration and UI regressions.
- `docs/workflow-engine.md`, this report: behavior, deployment and limitations.

Pre-existing uncommitted application and integration changes were preserved. The repository already contained uncommitted workflow groundwork when this pass began; those files are extended rather than treated as a separate application.

## Verification

- `npm test`: 146 tests passed. Includes the existing Gemini fallback, shared project quota, workspace isolation, workflow/webhook, approval/rejection/expiry, lease recovery and conditional/multi-app coverage.
- `npm run typecheck`: passed.
- `npm run build`: passed (production compilation and static generation).
- `npx playwright test --config playwright.renderer.config.ts tests/renderer/workflows.spec.ts`: 7 tests passed at 360/844/1440 widths; final rerun also checks renewal of automatic confirmation after edits.
- Additional regression checks prove a changed Gmail reply body cannot bypass a previously reserved message ID, and the approval-schema upgrade retains existing requests.
- `npm run test:workflows:readonly`: explicitly skipped because no signed-in `WORKFLOW_TEST_COOKIE` is configured. No real Composio read receipt was verified.
- `npm run workflows:worker`: failed explicitly with the missing worker credential error. No external email was sent. Outgoing mail and approvals were tested with fixtures.

## Operational blockers and remaining limitations

Provision `SUPABASE_SERVICE_ROLE_KEY` in a server-only environment, then run and supervise `npm run workflows:worker` with the same persistent absolute `AGENTOS_DATA_DIR` used by Next.js. Configure the verified Composio webhook subscription for app events. A read-only end-to-end verification still needs an authenticated owner session and authorized connected accounts. No credentials should be pasted into reports or browser state.

This release retains the existing owner-only management role model. Archived workflow status, human-friendly trigger catalog setup, editable pending approvals, automatic data retention and hosted/high-availability worker deployment are not implemented. Event registration remains an advanced configuration flow. Semantic plan completeness and sender/domain instructions are Gemini-evaluated; exact recipients, tools, accounts and employee boundaries are server enforced. Automatic mail falls back to human review when the provider schema lacks reliable source metadata. Duplicate/unknown write outcomes fail closed and need inspection; external providers without idempotency cannot offer exactly-once effects. Sensitive finance/payroll/administration actions continue requiring review.
