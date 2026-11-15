# AI and workflow reliability verification

> Historical coverage record: the test scripts and npm test commands described
> below were removed at the user's request on 2026-11-15. These commands are no
> longer available. Current changes use typechecking and production builds only;
> neither establishes live integration correctness. See `mastra-migration.md`.

The regression suite runs with `npm test` or, independently, `npm run test:ai`.
It needs no credentials, provider access, signed-in session, or cloud database.

Covered execution paths:

- Preserve the current user objective and tool ledger when trimming context,
  including after a model/project handoff.
- Refresh live preparation metadata without accumulating copies on worker resumes.
- Restore discovered function schemas, and remove them after authorization changes.
- Keep preparation and execution budgets separate, including mixed tool rounds.
- Preserve the model-request allowance across worker resumptions.
- Supply redacted, actionable errors and keep transient discovery failures retryable.
- Permit another available tool after an equivalent discovery failure.
- Refresh changed schemas before dispatch without replaying uncertain writes.
- Reject truncated tool proposals before dispatch and request a complete proposal.
- End canceled operations without sending another model request.
- Allow jobs to verify completion after their final allowed step, while prohibiting
  further actions at that limit.
- Repair malformed or schema-invalid structured model output once, accounting for
  each model attempt and respecting cancellation and allowance exhaustion.

`npm run test:ai:live` is an opt-in smoke check using the configured Gemini keys.
It consumes provider quota and checks structured generation plus a synthetic CRM
lookup. Its contact data and tool adapter are local fixtures. It never connects to
CRM, Gmail, Monday, or another external application and does not create jobs or
chat messages. It reports model/request counts rather than user records.

This smoke check does not establish live integration health. For signed-in,
read-only app checks, the repository provides `test:workflows:readonly` and
`test:jobs:readonly`; read their required session configuration before running.
Production acceptance still requires testing the deployed web/worker pair,
applied database migrations, current app permissions, real provider schemas,
approval callbacks, and receipts from the user's affected workflows. These code
changes require deployment of the web application and worker; they introduce no
new database migration.
