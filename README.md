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

## Current dashboard: P0 / Week 2

Week 1 authentication and workspace isolation are in place. The dashboard now focuses on agent creation and Gemini chat with structured output:

1. Open **Agents** to create an agent with a name, role, and instructions. Owners can edit or pause agents.
2. Open **Agent chat**, select an active agent, and describe a goal or ask a question. Follow-up messages include a bounded recent conversation history.
3. Read the response and expand **Validated JSON** to inspect its server-validated `decision` (`respond` or `clarify`) and `message` fields.
4. On **Agents**, click **Ask AI** or an agent’s **Open chat** button for a contextual side panel. The list and editor remain available while you chat.

Gemini credentials stay on the server. The UI shows whether Gemini is enabled or the fixed template is being used. Conversations stay in browser memory for the current page session and are not saved to the database. The assistant suggests settings but cannot change them or execute actions. The older email-draft sandbox endpoint still validates `subject` and `body`.

Tasks, approvals, knowledge editing, activity, and simulated billing are outside the current dashboard scope. The Integrations sidebar page uses Composio for the live app catalog and account authorization. Gemini chat discovers connected-app capabilities, executes real user-requested app tools with genuine results and receipts, recommends workflow apps, and opens OAuth connections in a popup from chat. Their simulator backend remains in the repository for later milestones.

Agent Chat now streams real Gemini replies and saves private conversations in Supabase. Apply the chat migration and configure the server API key as described in [Gemini chat setup](docs/GEMINI-CHAT.md). Chat uses the shared [Gemini quota scheduler](docs/GEMINI-CAPACITY.md), supporting numbered keys and the legacy `GEMINI_API_KEY`; `ENABLE_GEMINI` applies only to the existing task simulator.

Drafts use a fixed business-aware template by default. Optional Gemini uses the official server SDK with structured validation, bounded output, and a timeout:

```dotenv
ENABLE_GEMINI=true
GEMINI_API_KEY=your-key
GEMINI_API_KEY_1=
GEMINI_API_KEY_2=
GEMINI_MODEL_PRIORITY=gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.8-flash,gemini-3-flash-preview,gemini-2.5-flash,gemini-2.5-flash-lite
# See docs/GEMINI-CAPACITY.md for verified project mappings and distributed Redis setup.
GEMINI_LIMITER_BACKEND=sqlite
GEMINI_QUOTA_SAFETY=0.8
GEMINI_REQUEST_TIMEOUT_MS=12000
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

## Composio

The official `@composio/core` SDK is installed. See [Composio setup](docs/COMPOSIO.md) to configure the API key and verify connectivity with `npm run composio:check`.

## Search and public marketing pages

The owner-confirmed canonical origin is `https://www.auvantra.com`. Run
`npm run seo:validate` and `npm run test:seo` before deploying SEO changes.
See [the SEO release guide](docs/seo.md) for domain verification, sitemap submission,
Google Search Console indexing, and the optional public contact address setting.
