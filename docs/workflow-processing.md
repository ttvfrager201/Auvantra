# Typed workflow data and processing

This increment extends the existing workflow worker; it does not complete the platform overhaul.

## Root causes confirmed

The sequential executor passed earlier receipts to Gemini but did not resolve explicit parameter mappings. It had no independent processing operation, so extraction and decisions depended on the tool-argument generator. The agent decision schema could only select external actions. Numeric conditions were limited to equality against a previous receipt. Workflow persistence is currently SQLite, not Supabase, and the repository has no Inngest dependency.

## Implemented

- A typed execution context includes workflow/run/version identifiers, original instructions, trigger input, and persisted earlier receipts including action identity.
- Exact reference objects preserve JSON types. `{"$ref":"steps.0.data.0.id"}` selects the ID returned by the first step. `{"$ref":"event.id"}` selects trigger data. Paths are zero-based and relative to the stored receipt, including its `data` envelope.
- Missing data, future references, malformed references and prototype paths stop execution before action preparation. Definitions validate reference order before saving.
- Steps can specify `processing`: `select`, `filter`, `compare`, `sum`, or `semantic`. Numeric operations require finite numbers without coercion. Processing results use the existing `{successful:true,data:...}` receipt envelope and are persisted in the existing step table.
- Semantic processing uses the existing Gemini configuration and quota meter. An explicit JSON Schema is required. Structured output is validated before storage and downstream use, with at most three attempts. Credential-shaped fields are rejected.
- The bounded agent can request explicit processing operations separately from external actions. The editor exposes processing selection and configuration.
- External execution continues through existing account verification, schema validation, approval, persistent dispatch reservation and receipt handling.

Example processing configuration after a retrieval:

```json
{
  "operation": "filter",
  "input": {"$ref": "steps.0.data"},
  "path": "score",
  "operator": "lt",
  "value": 80
}
```

A following step can reference `steps.1.data`. Conditions can compare `data` to a boolean emitted by a `compare` operation. A skipped or failed step has no completed output; referencing it fails explicitly.

## Storage and deployment

No database migration is required for this increment: definitions are versioned JSON and processing results use existing step receipts. This does **not** implement the requested PostgreSQL/RLS migration or Inngest continuation. Do not treat the current SQLite worker as horizontally scalable or serverless-safe.

## Remaining overhaul requirements

The natural-language builder still saves reviewed agent stages and discovers concrete tools during execution. It does not bind every tool/schema during planning. Dependency-parallel execution, general foreach with independent item failure/retry, custom polling cursors/backfills, workflow-emitted triggers, normalized permission/trigger catalogs, generalized reconciliation, and the Supabase/Inngest storage/queue transition remain unimplemented. Existing application-specific approval/evidence policies remain; the core has not been made entirely free of integration-specific policies. Editor configuration of schemas/mappings still requires JSON knowledge. The mocked scenario tests establish engine behavior, not live provider compatibility or semantic-model accuracy.

No live test account actions are authorized or executed by these tests.

## Verification (2026-10-30)

- `npm test`: 167 passed, 0 failed. Includes typed references, deterministic processing, schema validation and semantic retries, persisted processing continuation, existing Gmail retrieval/approval/reply fixtures, GitHub/Slack/Calendar scenarios, cross-app CRM-to-Slack processing, approval/rejection, duplicate prevention, permissions, and tenant boundaries.
- `npm run typecheck`: passed.
- `npm run build`: passed.
- Targeted Prettier check and `git diff --check`: passed.
- `npm run test:e2e`: could not run because local Supabase is not running; the runner exited with its local-Supabase setup instruction.
- Live smoke tests and linked/cloud database tests were not executed. No credentials or database deployment settings were changed.

Pre-existing uncommitted workflow reliability changes were retained. The new implementation files are `context.ts`, `processing.ts` and `workflow-processing.test.ts`; existing schema, engine, services, store, editor and workflow/service tests were extended. No database migration was added.
