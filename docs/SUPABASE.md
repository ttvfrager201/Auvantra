# Supabase authentication setup

Supabase handles signup, login, verified sessions, organizations, workspace membership, and employee settings. The task simulator still uses the configured local persistent disk.

## Environment

Copy `.env.example` to the ignored `.env.local` (or configure your host's environment):

```dotenv
APP_URL=http://localhost:3000
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
AGENTOS_DATA_DIR=.data
```

Use the project Connect dialog to find the URL and publishable key. A service-role key and database password are not used by the application. Earlier `NEXT_PUBLIC_` URL/key variables are still supported, but server runtime variables are preferred when moving the same Docker image across environments.

## Database

For a new, empty project, paste the entire `supabase/migrations/202610240001_foundation.sql` into **SQL Editor → New query** and run it once. If it already ran successfully, do not rerun it. It creates RLS-protected tables and the `create_workspace` onboarding RPC. For an already-linked project, run `npm run supabase:push` to apply subsequent migrations. Employee CRUD and grants are added in migration 002; migration 003 hardens anonymous function access.

Verify access with:

```bash
npm run supabase:check
```

An anonymous connection check does not prove signed-in tenant isolation. The local integration tests exercise two real Supabase users separately.

For CLI-managed migrations instead of manually running SQL:

```bash
npm run supabase:login
npm run supabase:link -- --project-ref YOUR_PROJECT_REF
npm run supabase:push -- --dry-run
npm run supabase:push
```

Authenticate privately in your terminal. A manual SQL Editor run does not populate CLI migration history; reconcile that history before using CLI pushes against a manually initialized project. Do not delete existing data or blindly rerun the initial migration.

## Push Auth configuration with the CLI

After setting `APP_URL` and signing in with `npx supabase login`:

```bash
npm run supabase:config
npm run supabase:config -- --push
```

This derives the project from your environment, previews/pushes the Site URL and callback URLs, and keeps hosted email confirmation enabled. It leaves unrelated remote settings alone. Run it again after changing hosts. For custom Supabase domains, set `SUPABASE_PROJECT_REF` explicitly.

The standard confirmation email works without a custom template. Supabase may require custom SMTP or a paid plan before allowing template changes. If your project supports them, add `--email-template` to the configuration command to push the included cross-browser confirmation template; this option is off by default.

## Authentication URL configuration

In **Authentication → URL Configuration**:

1. Set **Site URL** to the exact value of `APP_URL`.
2. Add `${APP_URL}/auth/callback` and `${APP_URL}/auth/confirm` as allowed redirect URLs, replacing `${APP_URL}` with the actual origin.
3. Keep email/password signup enabled. Keep email confirmation enabled on the hosted project.

For local development, the URLs are `http://localhost:3000`, `http://localhost:3000/auth/callback`, and `http://localhost:3000/auth/confirm`. For a public preview or production host, use its HTTPS origin instead. Each deployment uses configuration; source code stays the same.

The default signup email confirmation link uses Supabase's PKCE flow and returns to `/auth/callback`. Open it in the same browser that started signup so its verifier cookie is available.

For confirmation links that can open on another device/browser, change **Authentication → Email Templates → Confirm signup** to use the Site URL form:

```html
<a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email"
  >Confirm your email</a
>
```

Use the explicit Site URL form for a single deployment. Set Site URL correctly before testing it. Do not substitute an internal container address. The confirmation handlers accept only the supported signup/email token types and always redirect to local application routes.

## Behavior

- Signup stores display/business metadata with Supabase Auth. If confirmation is required, the app shows an inbox message rather than trying to enter the dashboard.
- When signup or confirmation provides a verified session, `create_workspace` creates organization and owner membership transactionally.
- Login reuses existing membership. If a previous onboarding request failed, it retries provisioning. Concurrent requests cannot create two owner workspaces because the database enforces unique ownership.
- If onboarding still needs attention, `/onboarding` lets the signed-in user retry without creating another Auth account.
- The server verifies identity with `getUser()`. Next.js Proxy refreshes cookies using `getClaims()`; server authorization never trusts raw session cookies or user-editable roles.
- Membership and roles come from RLS-scoped database queries. Local simulator records reference those verified IDs and store no new passwords.
- Logout clears the current Supabase session. Obsolete local-demo cookies cannot authenticate.

## Local integration testing

`npm run supabase:start` launches an isolated local Auth/Postgres/REST stack through Docker. Its generated credentials are read by `scripts/run-e2e.ts` without being printed. Tests refuse cloud URLs and use a separate SQLite directory. Local email confirmation is disabled for these tests; the hosted project's settings are unchanged.

Official guides: [SSR clients and verified identity](https://supabase.com/docs/guides/auth/server-side/creating-a-client), [password signup](https://supabase.com/docs/reference/javascript/auth-signup), [CLI setup](https://supabase.com/docs/guides/local-development/cli/getting-started).

## Database isolation checks

Run `npm run test:rls` after linking. Tests use real PostgreSQL roles and synthetic fixtures across all tenant tables, employee RPCs, quotas, and append-only audits. They run in a transaction that rolls back, including all test Auth users. They send no emails.

## Google sign-in

The login and signup pages offer **Continue with Google**. `/auth/google` starts Supabase's server-side PKCE flow; `/auth/callback` exchanges the code, saves the session cookies, and reuses or provisions the user's workspace.

To enable it on a hosted project:

1. Create a Web application OAuth client in Google Cloud and configure its consent screen. Add the callback URL shown in Supabase's Google provider settings (normally `https://<project-ref>.supabase.co/auth/v1/callback`) as an authorized redirect URI in Google Cloud.
2. Enable **Google** in Supabase **Authentication → Sign In / Providers**, and save the Google client ID and secret there. Keep the secret out of the application and browser environment.
3. Set `APP_URL` to this deployment's public origin and allow `${APP_URL}/auth/callback` in Supabase **URL Configuration**, as described above.

Google provider credentials must be configured separately for each Supabase project; the application does not need additional Google environment variables. A complete sign-in test requires an enabled provider and a real Google account. Canceled or failed authorization returns to login with a recoverable error.

See [Supabase's Google sign-in setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-google?environment=server).

## Auvantra plans and billing foundations

The code defines Starter ($19), Pro ($39), and Business ($99) monthly entitlements, plus a seven-day review-first application trial. New workspaces receive one trial row at creation; the existing one-owner-workspace database constraint prevents the same Supabase account from repeatedly creating trial workspaces. This does not prevent a person from creating multiple accounts, so production trial-farming prevention remains incomplete. Existing workspaces receive a seven-day transition trial when the billing migration is applied unless they already have a subscription row.

Apply migrations in order, including `202611080001_auv_antra_billing.sql`, before enabling billing enforcement. It adds workspace-scoped invoice records, an append-only usage ledger, credit balance storage, and an atomic/idempotent usage RPC. Keep `BILLING_ENFORCEMENT=false` until the migration is applied and all three Stripe prices are configured; set it true only after verifying test-mode Checkout and webhook delivery.

In Stripe **test mode**, create three monthly recurring prices and set `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_PRO`, and `STRIPE_PRICE_BUSINESS` to those Price IDs. Set `STRIPE_SECRET_KEY` to a test secret and `STRIPE_WEBHOOK_SECRET` to the signing secret for `/api/webhooks/stripe`. Enable subscription and invoice events handled by the webhook. Configure the Stripe customer portal to allow plan changes and cancellations. The application creates subscriptions only from server-selected configured prices; do not set live keys during development.

Chat message and manually initiated saved-workflow counts use the durable Supabase ledger with idempotency keys and atomic plan checks. Provider token observations and estimated Gemini costs still use local SQLite; work-credit conversion, Composio price ingestion, reservations/settlement, schedule/event-trigger metering, and multi-host durable cost aggregation are not yet production-grade. Unknown provider expenses must remain unknown. The 70% contribution margin is a planning target only. Do not advertise it as measured or enable customer limits that lack completed metering.
