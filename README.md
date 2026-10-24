# AgentOS

A control center for a small business's AI workforce: configure employees, submit inquiries, review proposed actions, and track outcomes. Built from [the MVP specification](AGENTOS.md).

**Supabase handles signup, login, sessions, organizations, workspace membership, and employee settings.** Employee create/edit/pause/archive, tool grants, employee quotas, and their audit records are stored in PostgreSQL. Gmail/Calendar actions and billing remain simulations. Knowledge, task history, and simulator receipts still use SQLite on a configurable persistent disk.

## Run anywhere with Node

Requires Node.js 24 LTS and npm.

```bash
npm ci
cp .env.example .env.local
```

Fill in `.env.local`:

```dotenv
APP_URL=http://localhost:3000
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
AGENTOS_DATA_DIR=.data
```

Apply `supabase/migrations/202610240001_foundation.sql` once to a new Supabase project and configure its Auth URLs using [the Supabase guide](docs/SUPABASE.md). No service-role key is needed.

```bash
npm run supabase:check
npm run dev
```

Open the app, create an account, and confirm your email when prompted. Supabase stores passwords; the application does not create new local password credentials. Existing local-demo accounts are not converted into Supabase users: sign up again through Supabase.

For a production Node build:

```bash
npm run build
npm start
```

Set `APP_URL` to the exact HTTPS origin used on that deployment. Give `AGENTOS_DATA_DIR` a writable persistent disk path. Application code does not depend on Codespaces, an editor, a particular absolute path, or a specific Supabase project.

## Docker

With `.env.local` configured:

```bash
docker compose up --build -d
```

The image uses runtime Supabase configuration, and Compose mounts the simulator database in the `agentos_data` volume. The same image can run on another host with different environment values. Environment files and data are excluded from the Docker build context.

See [deployment and moving hosts](docs/DEPLOYMENT.md) for configuration, backups, and restore steps. This is a Node backend, not a static HTML export. SQLite currently requires one app instance with persistent storage; ephemeral/serverless hosts and multiple replicas need the remaining application data moved to PostgreSQL first.

## Try the workflow

1. Add services, prices, hours, and a time zone in **Knowledge base**.
2. Edit your supervisor's instructions and limits in **AI employees**.
3. Connect the Gmail and Calendar **simulators** in Integrations.
4. Create a task with a synthetic customer email and an optional future booking time.
5. Inspect the exact account, recipient, message, and event in **Approvals**.
6. Approve or reject. The simulator records receipts without sending email or creating an external event.
7. Review the timeline, metrics, and activity log. Billing offers simulated plan changes only.

Drafts use a fixed business-aware template by default. Optional Gemini uses the official server SDK with structured validation, bounded output, and a timeout:

```dotenv
ENABLE_GEMINI=true
GEMINI_API_KEY=your-key
GEMINI_MODEL=gemini-2.5-flash
```

Restart after changes. When enabled, inquiries, employee instructions, and business knowledge are sent to Google. Use synthetic data until you have verified provider terms and customer consent. The model cannot choose recipients or bypass owner approval.

## Authentication and data boundaries

- Request-scoped Supabase SSR clients, verified `getUser()` identity, cookie refresh through Next.js Proxy, email confirmation callbacks, signout, and recoverable onboarding.
- Organization and role come from Supabase membership rows under RLS, never browser input or user-editable metadata.
- `create_workspace` creates organization and owner membership in a database transaction. Repeated login and concurrent onboarding reuse existing membership.
- Verified Supabase IDs scope local simulator records. Old local session cookies cannot authenticate a request.
- Employee changes use owner-checked Supabase RPCs, database constraints, atomic quotas, and append-only audits. Existing local employees are imported once by their owner, preserving IDs and settings. The simulator refreshes a local employee mirror from Supabase before each request.
- Local simulator state uses SQLite transactions for task idempotency, approval hashes, owner-only execution, conflict checks, receipts, quotas, and append-only audit rows.
- Moving only the code keeps Supabase accounts/organizations but does not move local simulator content. Move the persistent volume too if you want to retain tasks and settings.

Planning still runs within the HTTP request; interrupted planning can be retried after two minutes, up to three attempts. Writes remain simulated; exactly-once external delivery is not claimed.

## Checks

```bash
npm run typecheck
npm test
npm run test:rls # linked database; synthetic fixtures roll back
npm run build
```

Browser tests use a separate local Supabase stack and isolated simulator database. They never use the cloud project's environment credentials:

```bash
npm run supabase:start
npx playwright install --with-deps chromium
npm run test:e2e
npm run supabase:stop
```

Local Auth has email confirmation disabled for automated tests. Production confirmation needs the Site URL and redirect configuration described in [SUPABASE.md](docs/SUPABASE.md). Unit tests cover onboarding failures, concurrency, role handling, runtime configuration, and local simulator initialization. Browser tests cover actual local Supabase signup/login/logout, workspace reuse, tenant separation, forged obsolete cookies, invalid callbacks, and confirmation-required UI.

## Remaining roadmap

Move the remaining simulator records to PostgreSQL, add durable Inngest jobs, implement vetted Composio OAuth/execution and receipt reconciliation, add Stripe test Checkout/webhooks, and complete live security/model evaluations and customer pilots. The initial schema is a foundation; its normalized task tables are not yet used by the current simulator runtime. No live external actions or payments are enabled.
