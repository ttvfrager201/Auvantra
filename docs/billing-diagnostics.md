# Billing GET 503 investigation

## Current finding

Railway's access log establishes an HTTP 503 from GET `/api/billing` with a 580 ms upstream duration. It contains no application exception. The original production exception and root cause are **not yet confirmed**. No claim of a deployed fix or authenticated production HTTP 200 has been made.

Read-only checks with the workspace's existing service credential returned HTTP 200 for the exact subscription lookup, subscription read, `ai_usage_snapshot` RPC, and invoice query in the configured Supabase project. No PostgreSQL error was returned. This does not prove that Railway uses the same runtime credential or project. Live Stripe access, an authenticated production session, and deployment management access are not available in this workspace; only the old test Stripe key is configured locally. No live charges, billing-record changes, or entitlement changes were performed during this investigation.

`billingPlans()` in the checked-out source only constructs an object from environment variables and static allowances. It does not call Stripe or validate live objects; missing variables alone do not throw there. Its evaluation and response serialization now have explicit stages so a deployed artifact/runtime failure there can be distinguished from provider or database failures.

## Patch

Each GET receives a generated UUID in `x-auvantra-request-id`. The server emits a structured `billing_request_failed` JSON line with the request ID, optional sanitized Railway edge request ID, failing stage, static query/operation description, exception class, safe error code, fixed sanitized message, status, and duration. A successful GET emits `billing_request_succeeded` with the same ID and HTTP 200.

Stages include authentication client/user verification, membership and organization lookup, local workspace mirror, billing database client, both subscription queries, Stripe client/subscription/invoice reads, plan mapping, timestamp conversion, `ai_sync_billing_state`, usage RPC, invoice query, plan construction, and response serialization. PostgreSQL/PostgREST codes survive conversion to customer-safe AppErrors. Stripe API exceptions are classified separately from database synchronization exceptions.

Arbitrary exception messages, stacks, SQL values, request headers, cookies, authorization tokens, provider responses, customer IDs, user/organization IDs, session URLs, and API keys are never serialized into these logs. Sanitized messages use fixed descriptions instead of attempting to redact arbitrary strings. Customer-facing errors retain the existing behavior; private diagnostics are not returned in the JSON body.

Authentication, owner authorization, organization query predicates, RLS, paid-plan selection, Stripe reconciliation semantics, and checkout handling are unchanged. Query failures continue to return errors, with no fabricated subscriptions, invoices, or usage on failure.

## Deployment and remaining verification

1. Deploy this source to the Railway API service. No SQL migration, Stripe setting change, webhook change, or live-mode flag change is required.
2. While signed in, request `/api/billing` through the Vercel website. Copy its `x-auvantra-request-id` response header.
3. Search Railway application logs for `billing_request_failed` and that ID (or the edge request ID). The access-log entry alone is insufficient. For a database failure, `operation` names the exact query and `code` contains the PostgreSQL/PostgREST code.
4. Use that production exception to fix the confirmed dependency/configuration/schema/code failure and add its specific regression test. Do not infer it from these simulated failure tests.
5. Repeat the authenticated production request and require HTTP 200. Confirm `billing_request_succeeded` for its request ID before declaring the live issue resolved.

The regression suite exercises the actual GET handler with local provider/database fixtures: 200 success, owner authorization, organization scoping, permission/missing-column/missing-relation/missing-RPC failures, Stripe API failures, synchronization database failures, invalid timestamps, plan construction failures, unique IDs, privacy, and no fake success data. These tests initiate no payments or cloud writes.
