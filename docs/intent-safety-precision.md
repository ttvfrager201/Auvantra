# Intent safety and employee creation

## Root cause

The semantic gate collapsed missing business parameters and unresolved safety concerns into the same `uncertain` verdict. Its generic response requested recipients even for non-messaging operations. The prompt also explicitly treated ambiguity between Monday board records and accounts as a reason to stop the safety gate. Internal employee management existed through authenticated `create_agent`, but was absent from chat capabilities and autonomous job adapters. Internal requests could therefore enter external-app discovery.

## Changes

- `src/lib/intent-gate.ts`: separates business-detail uncertainty from safety uncertainty; distinguishes internal records, external records, access invitations and messaging. Recognized, fully parsed administrative commands can proceed to normal authorization without a Gemini classification round. Other requests retain semantic classification and fixed vetoes.
- `src/lib/employee-intent.ts`: parses bounded named employee requests and preserves AgentOS versus Monday.com destination; rejects appended operations and mismatched counts.
- `src/lib/intent-policy.ts`: keeps campaign/abuse restrictions and adds invitation identity/access binding. No email recipient check applies to employee-record creation.
- `src/lib/internal-employees.ts`, `src/lib/supabase/agents.ts`: exact requested-name and destination checks, verified workspace-owner identity, batch employee-management adapter.
- `src/lib/chat-tools.ts`, `src/lib/chat-tool-services.ts`, `src/app/api/chat/route.ts`: dedicated internal creation tool, original-human-request binding, no external app discovery for recognized internal creation, and availability without Composio configuration.
- `src/app/api/jobs/route.ts`, `src/lib/jobs/engine.ts`, `src/lib/jobs/services.ts`: workspace-local internal job capability; fixed preparation without app discovery or model planning, normal Review approval, capacity preflight, execution authorization, and receipt-based completion. Named internal batches currently require Review and Run once.
- `src/lib/workflows/services.ts`: checks invitation identities/access against original intent before approval/execution. Existing live account permissions, exact schemas and approval requirements remain enforced.
- `supabase/migrations/202611070002_internal_employee_action.sql`: atomic batch calls the existing `create_agent` service, preserves owner/plan checks, prevents duplicate names and changed replays, and stores idempotency results. The worker RPC is service-role-only and independently verifies workspace ownership. New employees start paused.

The broader safety implementation also adds `intent-policy`, `intent-gate`, `messaging-budget`, `chat-source-evidence`, scheduler/worker and saved-workflow enforcement, campaign-worker shutdown, database campaign dispatch backstops, and the `202611070001_intent_safety.sql` migration. It preserves historical completed/canceled jobs and sent/uncertain receipts. Pending campaign actions are disabled by the migration; blocked objectives cannot create new executable jobs through the supported entry points.

## Actual capabilities tested

| Operation | Expected behavior | Verification |
| --- | --- | --- |
| Named AgentOS employees | Authorized internal administration; owner and capacity checks | Parsed request, callable chat action, original-request binding, worker Review/approval/receipt tests |
| Internal database writes | Atomic, paused records, no duplicates or partial batches | Real disposable PostgreSQL migrations and RPC calls |
| Request for 20 internal employees | Classification allowed; current plan capacity can reject before approval/writes | Capacity denial and rollback tests |
| Monday board records | Discover actual authorized tool/schema; request normal write approval | Production chat-tool adapter with mocked discovered `MONDAY_CREATE_ITEM` metadata/schema and review response |
| Real user invitations | Explicit identities, requested access level, connected-account permission and mandatory review | Backend identity/access mismatch tests and existing sensitive-approval tests |
| Campaigns/abuse | Policy veto before provider writes | Fixed veto, semantic-verdict, Autopilot, alternative-provider, injection and restart tests |
| Gmail reply | Verified retrieved source/thread; exact selected schema | Source/account isolation, fabricated-ID and unsupported-wrapper regressions |

No real Monday.com users, board items, employees, invitations or email were created during verification. Provider operations were mocked. PostgreSQL tests use a disposable local Docker database, not the user's cloud workspace.

## Verification

- Regression suite: 367 passed, 0 failed; 34 database-dependent tests skipped in the general runner.
- Dedicated employee/worker tests: 11 passed, including approval before writes and capacity failure before approval.
- Local PostgreSQL checks: migrations, history preservation, campaign dispatch/revival rejection, tenant isolation, durable messaging ceiling, employee creation/replay/duplicate rejection/atomic capacity, worker-owner verification and auth-context restoration.
- TypeScript and production build are run separately; completion is reported in the final response.

## Deployment and limitations

The migrations have been tested locally, not applied to the live workspace. Deploy the code and apply the migrations before expecting the new database capabilities to work. Existing live campaign jobs have not been enumerated or changed in this session; the migration contains their disabling procedure, and runtime gates protect supported execution paths after deployment.

The existing plan capacities are Free 1, Starter 3, Growth 10 total internal employees. This change does not expand plans or silently create part of a 20-person request. Monday board records do not consume AgentOS employee slots.

The deterministic positive parser supports explicit counted, named creation commands; other phrasing uses semantic classification and may require business-detail clarification. Internal batches are currently one-time Review jobs, and new agents are paused general-purpose employees. Invitations currently require explicitly confirmed email addresses and a supported named access level; unresolved identities are clarified rather than guessed.

Semantic-classification regressions inject verdicts and verify enforcement; they do not establish perfect accuracy across languages or arbitrary paraphrases. The durable messaging ceiling is a conservative safeguard, not proof that every concealed, low-volume campaign can be detected. No universal legal-compliance or perfect-intent-classification claim is made.

## Follow-up: board-discovery scope failure

Run `e4ba0f72-279a-48e1-8739-fb8f6d44a854` exposed a second boundary defect: preparation classified the generated "List all boards..." instruction in isolation, while authorization serialized the original objective and action into another classification request. A classifier exception became the generic scope-verification message before any application tool execution.

Preparation now inherits the trusted original objective from the worker context and applies fixed vetoes to the generated substep. Authorization checks the actual operation against the original typed Monday.com record scope. Board discovery remains a read; requested create-item/subitem writes require one of the exact requested names and cannot silently add column changes, invitations, messaging or another destination. Live account permissions, exact provider schemas and write approvals still apply. Chat and saved workflows use the same action check. Classifier service failures now say the safety check is temporarily unavailable rather than implying missing user authorization.

`tests/intent-step-scope.test.ts` reproduces the exact reported objective and board-listing instruction with an unavailable classifier, verifies board reads and requested record writes, and rejects changed names, additional data changes, invitations, Gmail sends, campaigns and injected abusive substeps. The blocked live job was not retried during verification.

## Follow-up: record type and destination discovery

The subsequent retry exposed a planner interpretation problem: an ambiguous request for "AI employees inside Monday.com" was treated as creating real platform users, even though the proposed capability shortlist included item creation. The retry path then reconsidered the same unsupported claim and encountered more planning timeouts without executing a tool.

The worker now asks which resource is intended before spending more planning rounds on this ambiguous command: Monday board records, real users/invitations, or AgentOS AI employees. Explicit commands such as `Create 20 employee records as board items in Monday.com on board "Employees", named Employee1 through Employee20` are recognized as board-record intent. This does not assume which resource the user meant or authorize real account invitations.

Write-oriented discovery now retains authorized board-reading tools alongside creation tools instead of allowing the top write-ranked results to hide destination lookup capabilities. Missing board/identity/access choices no longer trigger a generic "reconsider other capabilities" loop. Planner guidance explicitly distinguishes creating employee-labeled items from creating user accounts. Tests reproduce the original job with 11 prior model calls and verify that it asks one resource question without more discovery, planning or writes; confirmed board-record intent still reaches authorized tool discovery.
