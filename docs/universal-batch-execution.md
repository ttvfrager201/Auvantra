# Shared batch execution: first release

## Audit

The existing engine discovers authorized catalogs and caches schemas, but write-oriented shortlists can hide bulk capabilities. Plans generally prepare and dispatch one action per lease. Existing job-scoped approval already avoids model planning between immutable single writes; native batching should improve provider request counts rather than inventing a Gemini saving against that path. A provider-level success/log ID previously could not establish each individual batch item's outcome.

## Implemented

- Shared integration-independent capability detection in `src/lib/batch/capabilities.ts`, based on explicit provider batch-write semantics, concrete item schemas and indexed per-item output schemas. Arrays and natural-language tools alone do not qualify.
- Reusable strategy selection for verified native/typed compound operations versus sequential fallback, with item, chunk, payload and dependency bounds. Raw request/mutation composition is rejected. Async capability is identified but not executed without a verified monitoring adapter. Bounded parallel execution remains unsupported by the one-cursor lease model.
- Authorized discovery retains verified batch candidates and passes their contracts to the existing Gemini planner. No new AI provider or workflow engine.
- Existing preparation validates actual tool arguments and attaches a schema-fingerprinted batch contract. Live authorization detects contract changes. Exact-batch approval reuses the existing action hash/checkpoint and binds job ID/version and all arguments.
- AI Jobs dispatch uses `202611070004_native_batch_receipts.sql` to reserve every item atomically with dispatch. Native requests count every logical change against the configured change budget; tool/provider requests are recorded separately. No limits or subscription settings are raised by this feature.
- Durable per-item source identifiers, target, requested contents, provider IDs/results, errors and reconciliation eligibility. Duplicate reservations are rejected. Partial receipts atomically stop the job while retaining confirmed successes; cancellation/restart uncertainty marks unresolved items unknown. Unknown writes are never automatically resent. Complete jobs cannot contain unverified batch items.
- Metadata/schema caching and existing usage/latency metering are reused. The UI labels a verified native request **Approve this exact batch** and shows item/request counts without inventing a monetary credit estimate.
- A feature-readiness check prevents native writes before the storage migration is applied. Legacy workflows require single-record operations until they have the same durable item support.

## Changed files

`src/lib/batch/capabilities.ts`; `src/lib/jobs/{engine,services,store,schema}.ts`; `src/lib/workflows/{services,schema,context}.ts`; `src/components/jobs.tsx`; `supabase/migrations/202611070004_native_batch_receipts.sql`; `tests/universal-batch.test.ts`; `scripts/test-native-batch-postgres.ts`.

## Verification and measurable impact

Mocked categories cover CRM, project tasks, spreadsheet values, calendars, inventory and documents; individual email remains a sequential/strict-policy case. Tests include no bulk support, async detection, typed compound operations, ambiguous arrays, nested output schemas, partial failures/rate-limit errors, duplicate correlation indexes, schema drift and budget bounds. Existing multi-app, permission, pagination, approval and safety regressions run with the full suite.

For a verified 20-item provider contract, mocked provider requests decrease **20 to 1**. The deterministic post-approval path adds **zero Gemini rounds**. A timed mock measures sequential versus native request latency; its numbers are test-fixture timing, not a real-provider benchmark. Live Gemini input/output token usage and monetary cost were not measured; neither is claimed to improve by an invented percentage.

A disposable local PostgreSQL test verifies per-item reservation, unchanged logical-write budgets, partial-success persistence, restart and false-completion rejection. No real external records were created.

## Limits and deployment

This is a conservative, reusable first increment, not complete optimization for every Composio tool. Native execution requires machine-readable indexed receipt metadata; providers lacking it fall back rather than being assumed safe. Async polling/import adapters, automatic cross-provider reconciliation, bounded parallel write reservation, arbitrary GraphQL composition, local JSON-schema-reference resolution and generalized pre-existing-record pagination/deduplication are not implemented here. Unknown/explicitly rejected items currently stop for reconciliation; successful items remain durable and cannot be resent unchanged.

The planner still chooses concrete discovered tools; capability proofs and deterministic dispatch validation constrain that choice. This does not guarantee globally optimal planning. Exact schema/input/output limitations may exclude genuine provider batch APIs until a stronger verified contract is available.

Native batching is enabled in durable AI Jobs, not chat writes or legacy SQLite workflow execution. Apply the new migration and deploy/reload the worker before use. No live provider verification or live database migration was performed. Final check results are reported separately.
