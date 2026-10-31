# Exam grade execution guard repair — 2026-10-30

## Cause and actual trace

The error had one throwing site: `tick()` in `src/lib/workflows/engine.ts`, immediately after action preparation and before persisted approval preparation. The predicate required `gmailContentEvidence(outputs).missing.length === 0` for every Gmail write in a content-dependent workflow.

Both reported failures are present in the active `.data/agentos.sqlite` database:

- `f8bf79c3-2eb6-474a-8f7c-99bdc3001526`, created 2026-10-30 14:57 UTC (10:57 UTC-4).
- `8f1bda45-f9cb-471f-a40a-1210aee6c271`, created 2026-10-30 15:09 UTC (11:09 UTC-4).

Both have successful stored `GMAIL_LIST_MESSAGES` and `GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID` receipts. Search returned four message IDs. The first fetch preserved:

- Message ID and thread ID: `1a17ecf619fc9e9d`.
- Sender: `Infusion201 <infusion201@gmail.com>`.
- Subject: `Exam Grade`.
- `messageText`: `My exam grade is 65%` followed by CRLF.
- Full payload, MIME bodies and headers, successful status, immutable tool version, account identity, provider log ID and timestamp.

The body was **not lost** to the presentation normalizer. Raw structured `data` and display `presentation` were both persisted. The model correctly saw the grade and selected a reply. The guard then rejected that reply because three other search results were unread. It was a whole-batch prerequisite mistakenly applied to an individual action.

## Changes

- `src/lib/workflows/evidence.ts`: `gmailReplyEvidence()` matches the exact proposed source message/thread against successful, nontruncated, persisted read receipts from the same account. It rejects missing IDs, unread targets, cross-account targets, conflicting message/thread IDs and ambiguous threads. Previews and another nested message's body do not establish retrieval. Whole-search completeness checks remain at workflow completion.
- `src/lib/workflows/receipts.ts`: shared typed invocation evidence and `verifiedReads()` apply to arbitrary integrations. Processing results without an actual persisted tool action cannot grant retrieval evidence. Legacy receipts remain compatible through their persisted action identity.
- `src/lib/workflows/services.ts`: execution preserves structured results and display data separately, with server-owned integration/account/tool/version/write/log/timestamp evidence.
- `src/lib/workflows/engine.ts`: the failing guard now uses action-specific saved evidence. Prepared actions include source IDs, source step and actual content for review.
- `src/lib/workflows/schema.ts`: typed optional source metadata for prepared actions.
- `src/lib/workflows/store.ts`: approval hashes include evidence; dispatch fingerprints exclude changing evidence presentation so a changed receipt position cannot bypass duplicate prevention. Existing fingerprints without sources remain compatible.
- `src/components/workflows.tsx`: approval review displays the source message and content alongside the exact destination and proposed action.
- `scripts/workflow-worker.ts`: startup records a source runtime fingerprint.
- `scripts/repair-exam-workflow.ts`: explicit one-time, scoped repair using verified identity and saved real receipts. It refuses unrelated failures, creates a protected database backup, retains original failure history, and prohibits external dispatch while verifying the checkpoint.
- Regression coverage extended in `tests/workflow-evidence.test.ts`, `tests/workflow-services.test.ts`, and `tests/workflows.test.ts`.

## Actual saved workflow repair and execution

Workflow `57cd4bca-7fe4-40a8-8c43-48a32d94e86e` retained its identity, account, employee, manual approval setting, trigger, retries and execution limits. Version 1's broad “Process and Reply” stage was replaced in version 2 by separate retrieval, structured grade processing, and approval/action stages with explicit initial input/output bindings. Agent-mode continuation must adapt bindings to subsequent items; those later items were not run during debugging.

The two original failed runs remain unchanged. Recovery run `436d2ac9-c442-40d1-bd09-aa598e1585a9` reuses their actual read receipts with an explicit original-run reference and audit entry. It executed production Gemini processing, production parameter/schema/account/permission checks, and the corrected engine approval path against the active database.

Verified database result:

- Version: 2; cursor: 3; status: `waiting_approval`; error: null.
- Grade: 65.
- Recipient: `infusion201@gmail.com`.
- Reply: `Don't get discouraged! Every exam is an opportunity to improve. Keep studying, stay positive, and believe in yourself. You've got this!`
- Source/thread: `1a17ecf619fc9e9d`.
- Pending approval: `665b699e-85f5-4612-87f2-bf231a719e80`.
- External dispatches: zero. No approval was granted and no email was sent.

## Runtime verification

The running application is Next.js development mode from `/workspaces/Agent-OS`, listening on port 3000. Requests to its workflow dashboard succeed and its workflow API rejects unauthenticated access with 401. Both failed run IDs above match this host's active database.

Git HEAD remains `919eef0b8cb9c6f29599881885b4347f99356cd7`; the fix is an uncommitted working-tree change. The old Node workflow worker was stopped and replaced from the current source against the same database and environment. Its startup fingerprint is `2f90f1536bb7d7b8`, independently recomputed from the current engine/services/evidence/receipts/store files. Its heartbeat advances and the recovered run remains pending approval. There is no Inngest implementation or Inngest worker in this repository. No environment credentials were printed or changed. Verification applies to this running workspace, not an unidentified separate remote deployment.

No schema migration is required: existing JSON definitions, receipt and action columns store the new metadata. The actual workflow definition data was migrated to version 2. A protected SQLite backup was created before changes.

## Verification and limits

- `npm test`: 172 passed, zero failures. Includes the actual four-hit/one-fetch failure shape, 65 and 80 percent approval paths, exact reply/source/destination payloads, missing/foreign/display-only evidence, legacy receipts, non-Gmail structured results, approvals/rejection, retries, duplicate prevention, restart continuation and tenant isolation.
- `npm run typecheck`: passed.
- `npm run build`: passed.
- `git diff --check`: passed.
- `npm run test:e2e`: blocked; local Supabase is not running. The runner refused cloud fallback.
- Live repair: reached the real approval checkpoint using saved real Gmail content, current Gemini, and current Composio metadata/account/permission checks. External dispatch was explicitly prohibited in the repair runner.

Human approval is still required. Delivery after approval has not been tested or authorized. The other three messages were not read or acted on during repair. Existing five-action workflow limits may require separate review for processing an entire mailbox; they were preserved. This change does not implement the broader Supabase/Inngest migration or general batch scheduler overhaul.
