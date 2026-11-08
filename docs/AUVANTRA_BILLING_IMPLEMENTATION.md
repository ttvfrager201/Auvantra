# Auvantra billing implementation and verification

Current plan policy: **paid subscriptions only; no free trial**. This supersedes the introductory-trial portions of the original brief.

Status: implemented locally; **not yet verified as production-ready**. No live charges or live billing activation were performed. The validated migration chain has now been applied to the linked Supabase project.

## Reused

Existing Supabase identity and workspace membership checks; owner-only mutation boundaries; Stripe Checkout/Portal and signed webhook endpoint; existing subscription and billing-event tables; existing billing controls and styles; Gemini token metadata; Composio authorization, scoped approvals and semantic safety gates; existing workflow/job engines and per-job limits. Existing working-tree changes were retained.

## Implemented

- Published Starter $19 / Pro $39 / Business $99 monthly allocations and paid-only onboarding.
- Production fails closed on absent/expired subscriptions. Development bypass applies only outside production. Billing management remains accessible after expiration.
- Checkout chooses deployment-owned Price IDs, reuses customers, reserves a durable checkout idempotency key, checks Stripe for existing subscriptions, and uses approved application redirects. Plan changes/cancellation use Stripe's configured Billing Portal.
- Webhooks verify raw-body signatures, retrieve authoritative subscriptions/invoices, synchronize periods, plan, status, cancellation and trial fields, and reject mismatched customers or unknown prices. Event IDs and timestamp guards prevent replay/stale state changes. Checkout success URLs never grant access.
- Invoice history and Stripe-hosted receipts. `charge.succeeded`/`charge.updated` record verified USD fees from Stripe balance transactions; other currencies stay unknown rather than using an invented exchange rate.
- Durable PostgreSQL usage reservations, settlements, immutable usage/cost ledgers, compensating refunds, cycle-aware balances, immutable credit-policy archives, and workspace RLS.
- Chat reserves message capacity before generation, counts one usable user turn, meters model resources independently of messages, and releases the message reservation for an empty failed response. Streaming chunks and internal model calls are not additional messages.
- Gemini input/output/thought tokens are recorded durably with model-specific optional estimated rates. Tool dispatch records work credits and an explicitly unknown Composio expense when actual provider cost is unavailable.
- Model reservations settle observed usage; unknown provider outcomes retain their reservation for operator reconciliation. Estimates cannot become unlimited execution: each next operation must reserve allowance. Observed usage exceeding an estimate is recorded, never silently discarded or converted into an automatic purchase.
- Native and legacy workers validate entitlements. Explicit queued jobs and scheduled/event children consume one logical workflow execution; retries/resumes do not consume a second run. Native jobs use database concurrency checks; legacy execution uses shared expiring database leases.
- Atomic limits for employee activation, membership, native schedules/triggers/concurrency, shared legacy schedule/trigger registration, and connected application slots. Execution checks application eligibility after a downgrade. Excess employee/schedule/trigger records are paused, not deleted. Existing local workflow definitions and checkpoints are preserved.
- New workspaces receive inactive billing accounts and no free execution entitlement. Former introductory workspaces are set inactive without deletion or automatic charges. Historical trial tables/records are retained for audit only.
- Dedicated `/dashboard/billing`, real usage/reservation progress, 80/95/100% states, trial/payment/cancellation states, plan cards, invoices and publicly documented `/billing-policy`.
- Internal `/admin/billing` and `/api/admin/billing` require explicitly allowlisted authenticated Supabase subject IDs. Revenue, recorded cost categories, target margin, missing data, heavy credit users and failed/retried jobs are reported separately. Unknown costs prevent a complete margin claim.
- Activity-history RLS windows retain underlying records and execution checkpoints.

## Files

Core: `src/lib/billing.ts`, `usage-reservations.ts`, `provider-costs.ts`, `work-credit-policy.ts`, `billing-finances.ts`, `billing-admin.ts`, `application-entitlements.ts`.

Integration: `src/app/api/billing/route.ts`, `src/app/api/webhooks/stripe/route.ts`, `src/app/api/chat/route.ts`, `src/app/api/integrations/route.ts`, `src/app/api/workflows/route.ts`; `src/lib/chat-generation.ts`, `chat-continuation-worker.ts`, `chat-tool-services.ts`, `workflows/services.ts`, `workflows/engine.ts`, `workflows/chat.ts`.

UI: public `/pricing` linked from the homepage, with plan selection leading to authenticated billing; `src/app/pricing/page.tsx`, `src/app/page.tsx`, `src/app/landing.module.css`, `src/components/workspace-controls.tsx`, `dashboard.tsx`, `src/app/dashboard/[[...section]]/page.tsx`, `src/app/dashboard/dashboard.css`, `src/app/billing-policy/page.tsx`, `src/app/admin/billing/page.tsx`, `src/app/api/admin/billing/route.ts`.

Operations/tests: `.env.example`, local ignored `.env.local`, `package.json`, `scripts/configure-stripe-test.ts`, `scripts/import-billing-costs.ts`, `scripts/reconcile-stripe-subscriptions.ts`, `scripts/test-billing-postgres.ts`, `supabase/tests/billing.sql`, `tests/billing-accounting.test.ts`, `tests/billing-api.test.ts`, `tests/billing-entitlements.test.ts`, updated adapter fixture in `tests/workflow-services.test.ts`. Existing `tests/billing-plans.test.ts` was reused.

## Migrations

Existing pending migration `202611080001_auv_antra_billing.sql` is reused. Added `202611080002` through `202611080017`:

1. billing reservations and provider cost events
2. plan catalog and resource entitlements
3. complete Stripe subscription state
4. billing reporting and aggregate usage snapshot
5. application slots, predictable downgrade reconciliation and logical job metering
6. credit balances, immutable records and compensating refunds
7. atomic meter compatibility entry point
8. durable normalized trial eligibility
9. app execution eligibility and OAuth reservation expiration
10. historical cost attribution and evidence references
11. quota-aware worker claims and paid employee capacity preflight
12. activity history windows
13. shared legacy workflow execution leases and resource capacity
14. immutable configurable credit-policy archive
15. execution seat eligibility after membership downgrades
16. paid-only workspace initialization, retirement of local introductory grants, and removal of trial access

No destructive data deletion or manual production SQL is required. The linked Supabase project initially lagged behind the local migration chain. The reviewed chain, including its earlier required migrations, was applied successfully with `npx supabase db push --linked --yes` after disposable PostgreSQL validation.

## Environment

Stripe placeholders are present in `.env.local` and `.env.example`; existing values were preserved.

```
STRIPE_SECRET_KEY=                 # sk_test_...
STRIPE_WEBHOOK_SECRET=             # whsec_...
STRIPE_PRICE_STARTER=              # monthly USD 1900 cents
STRIPE_PRICE_PRO=                  # monthly USD 3900 cents
STRIPE_PRICE_BUSINESS=             # monthly USD 9900 cents
STRIPE_PORTAL_CONFIGURATION=       # configured test Billing Portal configuration
STRIPE_LIVE_AUTHORIZED=false
AUVANTRA_ADMIN_USER_IDS=           # comma-separated verified Supabase UUIDs
AUVANTRA_WORK_CREDIT_POLICY=       # optional public resource-unit policy JSON
```

Existing configuration: `APP_URL` must be the approved public application origin; Supabase URL/service-role key must be deployed to web and workers. `BILLING_ENFORCEMENT=true` enables the same checks in development; production always enforces subscription access. `GEMINI_MODEL_COSTS_USD_PER_MILLION` optionally supplies known model-specific USD input/output rates, including actual returned model-version names. These are estimates, not verified invoices.

Default credit policy: 1 credit / 1,000 observed Gemini tokens rounded up per request; 1 credit / dispatched integration attempt. Optional JSON fields: `version`, `tokensPerCredit`, `toolCredits`, `modelMultipliers`. Changing the definition generates a new content-addressed policy ID and preserves historical policy definitions. Deploy the same policy to web and workers. Updated resource policy is publicly visible at `/billing-policy`; this does not expose internal USD provider rates.

## Deployment steps

1. Review the whole existing working tree and pending migration chain. Back up the target database through the normal Supabase backup process.
2. Run `npm run test:billing:postgres` against disposable Docker PostgreSQL. This loads every SQL migration; it does not use the linked project.
3. Point a staging deployment at a staging Supabase project. Link deliberately with `npx supabase link --project-ref <staging-ref>`. Run `npx supabase db push --linked --dry-run`, review, then `npx supabase db push --linked`.
4. The supplied test key and Price IDs have already been verified in this session; skip provisioning for this configured account. For a fresh account, put a **test** Stripe secret in `.env.local`, then run `npm run stripe:configure:test`. Copy printed public Price IDs into the three placeholders. The script refuses live keys. The supplied three Price IDs were independently retrieved from Stripe and verified active, TEST mode, USD, monthly, and exactly $19/$39/$99. Existing products/prices were reused.
5. The test Billing Portal is already configured in this session; its ID is saved as `STRIPE_PORTAL_CONFIGURATION`. For a fresh account, configure the Stripe test Billing Portal for the three allowed monthly prices, payment-method updates, invoices, cancellation and the intended upgrade/proration/downgrade policy. No arbitrary customer-supplied price is accepted by Checkout.
6. The test endpoint and signing secret are already configured in this session, but the Codespaces host blocks unauthenticated delivery. On a publicly reachable deployment, register the HTTPS endpoint `/api/webhooks/stripe` for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.created`, `.updated`, `.deleted`, `invoice.paid`, `.payment_failed`, `.finalized`, `.voided`, `charge.succeeded`, `charge.updated`. Set that endpoint's signing secret. For local forwarding, use the Stripe CLI's **different** generated signing secret.
7. Reconcile any existing linked Stripe subscriptions using `node --env-file=.env.local --import tsx scripts/reconcile-stripe-subscriptions.ts`. This reads Stripe and repairs local state without creating payments. Deploy migration-compatible web and worker code together. Set `APP_URL`, Stripe test configuration, administrator subject IDs and identical credit policy on all instances. Restart local Next.js after editing `.env.local`.
8. Validate a confirmed new Supabase account and plan selection, concurrent chat requests, normal individual Gmail approvals, a manual saved run, a schedule/event, an employee, test Checkout, signed activation, portal changes, failure/recovery, cancellation, renewal and actual invoice links. Replay/reorder events using Stripe test tooling. Inspect durable ledger and reservation state after a worker restart.
9. Import real direct cost evidence as available: `node --env-file=.env.local --import tsx scripts/import-billing-costs.ts costs.json`. Input is a JSON array with organization ID, unique event key, category, provider, observed USD cost, estimated/verified status, invoice/evidence reference, timestamp and policy version. Unknown expenses must remain unknown.
10. Review results and unresolved blockers before promoting migrations/code to production. Live billing requires a separate explicit authorization; keep `STRIPE_LIVE_AUTHORIZED=false` during this task.

## Verification and limits

Verification performed locally:

- `npm test`: 462 tests, 428 passed, 34 skipped, 0 failed at the last full-suite run.
- Focused billing suites: 18 passed; the final billing/jobs/workflow HTTP suites total 20 passed, including HTTP ownership/origin/price/idempotency/Portal contracts, paid-only subscription states, policy versioning, costs, margins and signature checks.
- `npm run test:billing:postgres`: passed with every migration, real RLS, refunds, downgrade/resource checks, membership seat checks, shared runner limits and 12 simultaneous reservation attempts (exactly 3 admitted at a limit of 3).
- `npm run typecheck`: passed.
- Public pricing browser check: HTTP 200, three plan cards, three plan-selection links, and no horizontal overflow at 375px. Desktop/mobile screenshots were captured for visual review.
- Real Stripe API: all three supplied prices verified active, monthly USD TEST prices; TEST Portal and webhook configuration created.
- Real Supabase API: deployed plan catalog matches all four allocations; deployed reservation RPC rejects an unrelated identity without creating usage. The linked migration list confirms every migration through `202611080016` is applied; paid-only migration `202611080017` was then applied and remotely verified to leave no active local trial grants.
- Local webhook endpoint rejects an invalid signature with HTTP 400; the external Codespaces endpoint still returns host-level HTTP 401.
- Prettier check of billing-related files: passed. No dedicated lint command is configured.
- `NEXT_DIST_DIR=.next-billing-final npm run build`: production build passed; the final rerun also passed with the public pricing route and purchase navigation.
- Supabase migration inspection/dry run succeeded; `npx supabase db push --linked --yes` subsequently applied the reviewed pending chain successfully.

Local checks and results are summarized in the final task response. The PostgreSQL suite uses real disposable PostgreSQL, complete migrations, real RLS, simultaneous sessions and transaction/constraint tests. Unit/HTTP tests mock Stripe/Supabase transport; signature tests use the real Stripe SDK with locally generated test signatures. They are **not** externally completed Stripe or Supabase customer journeys. No new paid Gemini/Composio test action, Stripe charge, subscription or payment was created. Stripe test Portal and webhook configuration were created; price verification used real read-only Stripe API calls.

Pre-production blockers:

- Stripe TEST Price IDs are verified. A test Billing Portal was created for plan changes, next-cycle downgrades, cancellation, payment methods and invoices. Its configuration ID and a new test webhook signing secret were saved privately in `.env.local`. External Checkout completion and the complete lifecycle are not verified.
- The approved Codespaces URL returns HTTP 401 to unauthenticated webhook delivery. Use a publicly reachable deployment/webhook endpoint or a validated local Stripe forwarding setup before relying on automatic entitlement activation. The test webhook is configured but delivery is blocked by host access control.
- Linked migrations are applied. A full external signup-to-payment journey is still not verified.
- Unknown/aborted model reservations need provider-evidence reconciliation. They are deliberately not expired automatically, which would allow still-running work to overspend. Add and validate an operator reconciliation process before general availability.
- Existing legacy workflow definitions/checkpoints and chat continuation storage remain SQLite-backed. Billing counters are shared PostgreSQL, but full legacy execution durability across ephemeral web/worker instances still needs a durable job-store migration or deployment guarantees. This is a remaining reliability blocker, not something billing-ledger durability fixes.
- Free trial farming no longer grants any execution allowance: trials have been removed. Normal signup/automation abuse controls and existing safety policies still apply.
- Provider rates are initially missing. Some internal safety/discovery/planning calls and third-party platform overhead may not carry complete workspace cost attribution. Reconcile actual provider invoices before relying on measured contribution margins.
- Stripe fees are verified when a USD balance transaction is available. Fee adjustments/refunds and non-USD accounting need reconciliation; infrastructure and Composio expenses require actual cost evidence/imports.
- Downgrade resource selection is deterministic and preserves data. Cross-system automatic reconciliation and user selection of which application/member resources remain eligible require further end-to-end verification. No member records are removed.
- Alerts currently appear in the authenticated admin report/logs; external paging or email notifications were not configured or sent.
- No dedicated lint tool/script exists in the repository; formatting checks and TypeScript were used. Do not interpret skipped integration tests as passing external integrations.

## Contribution margin

70% is a target, never a guaranteed result. Target direct cost / contribution per subscriber is Starter $5.70 / $13.30, Pro $11.70 / $27.30, Business $29.70 / $69.30. Initial AI-plus-Composio assumptions ($1.72 / $4.00 / $11.84) are planning assumptions only and are not recorded as measured expenses. Recorded-cost alerts compare known expenses with the target budget without reducing customer allowances. Complete, verified monthly cost evidence is required before claiming an actual 70% margin.

## Final paid-only verification

After the no-trial change: full suite 428 passed / 34 skipped / 0 failed; focused billing/jobs/workflow suites 20 passed; full-migration PostgreSQL tests passed; TypeScript and production build passed. Browser assertions verify three paid plans, zero trial copy, no mobile horizontal overflow, and Choose Starter leading to `/login?billing=1`. No paid execution is granted on account creation. Existing historical records remain intact.
