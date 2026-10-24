AGENTOS
Complete MVP specification & step-by-step build roadmap
Version: 1.0 | Prepared: October 24, 2026 | Founder mode: solo developer, $0 initial infrastructure target
Product promise: An AI workforce control center for small businesses. A business can connect existing tools,
configure AI employees, hand them bounded tasks, review approvals, and see measurable results.
First demo: A business receives an inbound lead, AgentOS interprets it, drafts a response, checks calendar
availability, asks the owner to approve the exact action, executes it through a connected account, and logs the
outcome.
Scope rule: Integrate broadly with Composio, but ship only two or three vetted app workflows first. The marketing
claim of 1,500+ integrations does not mean 1,500 production-ready workflows in your app.

Executive build order
Priority

Build this

Done when

P0 / Week 1

Auth, organizations, RLS, protected
dashboard

Two demo businesses cannot read each other’s data

P0 / Week 2

Create agents + Gemini chat / structured
output

An agent returns validated decisions and no secrets
reach the client

P0 / Weeks 3-4

Tasks, durable runs, Composio integration,
approvals

Real Gmail/Calendar task executes only after approval

P1 / Weeks 5-6

Team orchestration, metrics, limits, Stripe in
test mode

Paid-plan rules work in test and all actions are logged

P1 / Weeks 7-8

Pilot tests, deployment, product demo,
fundraising assets

3-5 businesses tested the product and feedback is
documented

1. MVP scope: what to build and what to skip
Ideal first customer
One small service business with high inquiry volume, for example cleaning, landscaping, salons or home services.
The first workflow is inbound lead-to-booking. Do not support all business industries equally in version 1.

Mandatory v1 modules
• Account registration, login and one organization workspace per business; owner and member roles.
• AI Employees: create/edit/pause agents, role presets, instructions, permitted tools and per-task limits.

AgentOS | Build-ready MVP blueprint | Oct 2026

Page 1

• Agent sandbox chat for testing against synthetic or non-sensitive examples.
• Tasks: input, assignee, run history, lifecycle states, idempotent retries and failures.
• Supervisor workflow: route an inquiry to sales and booking specialist logic.
• Composio: one customer-authorized Gmail account and Google Calendar connection; Google Sheets optional.
• Approval inbox: exact email recipient/content and calendar event reviewed before external write actions.
• Knowledge: manually entered service descriptions, hours, FAQ and pricing; retrieval after basic flows work.
• Activity and outcome dashboard: tasks processed, approvals, booking outcomes, errors and usage.
• Stripe test-mode Checkout, subscription webhooks, customer portal, and server-enforced plan entitlements.
• Organization-level authorization, RLS, credential isolation, audit history and rate limiting.

Explicitly out of scope
Voice calls, WhatsApp, SMS billing, auto-purchasing, autonomous browsing, agent-generated executable code,
unsupervised mass outreach, marketplace of agents, mobile app, enterprise SSO, complex multi-tenant
white-labeling.

2. User journey and acceptance criteria
1. Sign up and create workspace. User sees only their organization; invite flow can be postponed.
2. Choose a template. Owner picks Sales + Booking team, enters service offerings, service area and appointment
duration.
3. Connect applications. OAuth links the owner’s Gmail and Calendar; AgentOS stores opaque connection
identifiers, not raw credentials in browser.
4. Run a sample inquiry. Input: customer asks for cleaning next Tuesday. Gemini parses request into typed fields.
5. Review suggestions. Agent proposes reply and time slot. Approval screen shows exact tool action and payload.
6. Approve, execute and verify. Trusted backend executes once, checks provider response and records external
IDs.
7. See the result. Dashboard shows completed workflow or actionable failure with logs and duration.
Definition of done: A new test customer can complete the seven-step journey without developer intervention;
unauthorized users cannot read or execute another organization’s actions; retries cannot duplicate sent emails or
calendar bookings.

AgentOS | Build-ready MVP blueprint | Oct 2026

Page 2

3. Stack and architecture
Layer

Recommended stack

Notes

Web

Next.js App Router, TypeScript,
Tailwind, shadcn/ui

Server-rendered dashboard + protected route handlers.

Identity and data

Supabase Auth, PostgreSQL, Row
Level Security

Use migrations; scoped queries; server-side membership
verification.

AI

Google Gemini with official
@google/genai SDK

Use structured JSON output, prompt limits, test fixtures; keep
provider replaceable.

Workflow

Inngest

Durable steps, retries, timeouts and resumable approvals.
Confirm runtime support before deployment.

Orchestration

Typed workflow state machine; add
LangGraph.js later

A deterministic supervisor is easier to test than broad
autonomy.

App integrations

Composio SDK/session tools

Customer-specific connected-account IDs; read-only and
write scopes separated.

Subscriptions

Stripe Checkout, Billing, Customer
Portal

Test mode initially; server-verified webhook state.

Hosting

Free-compatible Next.js hosting
with durable Inngest endpoints

Validate supported runtime before selecting
Cloudflare/Vercel deployment.

Observability

App logs, run events, Sentry
optional

Never log OAuth tokens or sensitive email bodies by default.

Request / action architecture
Browser -> authenticated Next.js route -> organization authorization -> task record -> Inngest workflow ->
Gemini structured decision -> AgentOS permission policy -> approval record (if write) -> verified human approval
-> Composio execution -> outcome/audit/usage updates -> dashboard.

AgentOS | Build-ready MVP blueprint | Oct 2026

Page 3

4. Data model
Table

Key columns and rules

organizations

id, name, owner_id, created_at

organization_members

organization_id, user_id, role; unique pair

agents

id, organization_id, template, name, instructions, status, model_config

agent_tool_grants

agent_id, provider, action_key, access_level, enabled

workflows

id, organization_id, type, version, enabled, config

tasks

id, organization_id, workflow_id, initiator_id, input_json, status, created_at

task_runs

id, task_id, attempt, state_json, started_at, completed_at, error_code

task_events

id, run_id, event_type, safe_payload_json, timestamp

approvals

id, organization_id, run_id, action_key, immutable_payload_json, payload_hash, status,
expires_at, reviewed_by

integrations

id, organization_id, provider, composio_connection_id, status, connected_by

knowledge_items

id, organization_id, type, title, content, updated_at

subscriptions

organization_id, stripe_customer_id, stripe_subscription_id, price_id, status, period_end

usage_records

id, organization_id, run_id, model, tokens_in, tokens_out, tool_calls

webhook_events

provider, external_event_id UNIQUE, processed_at, payload_digest

audit_logs

id, organization_id, actor_kind, action, resource_id, created_at

Security: Each business-owned row carries organization_id. Enable and test RLS. Only use service-role credentials
on server-side code, enforce policy before execution, and use append-only audit logging for consequential
actions.

AgentOS | Build-ready MVP blueprint | Oct 2026

Page 4

5. API and backend contracts
API / endpoint

Action

POST /api/organizations

Create organization after auth

GET / POST /api/agents

List and create organization-scoped agents

PATCH /api/agents/:id

Edit agent with owner authorization

POST /api/agents/:id/test

Run short Gemini test conversation with limits

POST /api/tasks

Create task; enqueue job with idempotency key

GET /api/tasks/:id

Return status and scoped timeline

POST /api/approvals/:id/decision

Authorize exact action or reject; atomic status transition

POST /api/integrations/composio/connect

Start provider connection for authorized member

GET /api/integrations

List connection status without exposing secrets

POST /api/stripe/checkout

Generate Checkout Session for owner

POST /api/stripe/portal

Open Stripe customer portal

POST /api/stripe/webhook

Verify raw signature and idempotently sync entitlements

GET / POST / PUT /api/inngest

Background function endpoint

6. Agent execution: safe implementation
Start with three logical roles, not three autonomous loops
• Supervisor: validates input, selects supported workflow, routes actions and caps steps.
• Sales: extracts customer name, service need and drafts a helpful reply.
• Booking: checks approved calendar tool and proposes appointment details.

State machine
QUEUED -> PLANNING -> RUNNING -> WAITING_APPROVAL -> EXECUTING -> COMPLETED. Failure, cancellation
or approval rejection enter terminal states with audit events. Retries use a stable task/action idempotency key.

Tool policy
• Never pass unrestricted Composio toolsets directly to the LLM. Expose an allowlist with defined JSON schemas
and permissions.

AgentOS | Build-ready MVP blueprint | Oct 2026

Page 5

• Separate read actions (calendar availability) from external write actions (send email, create event).
• Use hard step/token/time ceilings per job. Stop on repeated failures or empty data.
• Prompt-injection defense: treat emails, web pages and CRM records as untrusted data, not instructions.
• Before an external write, freeze exact payload, recipient, business account, expiry and a hash for approval.
• On execution, verify tenant, action scope, approval and hash; then execute once and store provider receipt.

7. Composio connection plan
• Create a Composio project; store the API key only in the backend environment.
• When organization owner connects an app, initiate a per-customer authorization flow and store a connection
reference mapped to organization_id.
• Support Gmail read/draft first, then approved send. Support Calendar free/busy read first, then approved event
creation.
• Only expose the specific Gmail/Calendar actions you implement and audit. The remaining app catalog is
discoverable but disabled until validated.
• Handle revoked credentials, reconnect state, expired connections, provider rate limits and failed actions.
• Composio pricing currently lists 100K free tool calls monthly; Composio-managed shared apps have their own
lower included limits, and premium tools may cost extra. Check account-level quotas before claiming zero
production spend.

8. Stripe: complete test-to-live workflow
• Create products and recurring Price IDs: Free ($0), Starter ($29/mo), Growth ($99/mo) as hypotheses.
• Example entitlements: Free 1 agent / 25 tasks; Starter 3 / 300; Growth 10 / 1,500. Enforce limits on backend and
revise based on real cost.
• Create Checkout Sessions on your server, with validated price IDs and authenticated organization owner.
• Provision only from verified events; never trust return/success URL or client-reported plan.
• Listen to checkout.session.completed, subscription created/updated/deleted, invoice.paid and
invoice.payment_failed as appropriate.
• Verify Stripe signature using raw request bytes and STRIPE_WEBHOOK_SECRET; store event IDs uniquely to
prevent duplicate processing.
• Provide customer portal to update payment methods and manage subscriptions.
• Develop using Stripe test mode. A minor may need a legal guardian as account owner before live payments;
check account eligibility and business agreements.

9. Build schedule: detailed eight-week plan
WEEK 1 | Foundation
• D1: Create GitHub repo, Next.js + Tailwind + shadcn/ui, local environment and README.
• D2: Create Supabase project, Auth, organizations/members migrations.
• D3: Add RLS policies for all tables; test tenant A vs tenant B.

AgentOS | Build-ready MVP blueprint | Oct 2026

Page 6

• D4: Build protected dashboard shell, onboarding and workspace switcher if needed.
• D5: Add agents schema and CRUD endpoints.
• D6: Build agent cards and creation form.
• D7: Test deploy preview and fix authorization issues.
Exit criterion: Exit: user can sign up, create organization and configure an agent.

WEEK 2 | First useful AI agent
• D8: Add Gemini server adapter and JSON schema validation using Zod.
• D9: Implement agent test chat; cap prompt length, token count and calls.
• D10: Sales agent extracts details from an inquiry.
• D11: Generate customer-specific draft replies.
• D12: Save chat, task and event logs.
• D13: Implement knowledge base as structured business fields.
• D14: Write 20 regression test cases for extraction and prompt injection.
Exit criterion: Exit: an agent consistently prepares a structured reply based on business knowledge.

WEEK 3 | Workflow engine
• D15: Set up Inngest endpoint and durable task function.
• D16: Create task_runs and task_events.
• D17: Implement state transitions and retries.
• D18: Build tasks table, detail view and timeline.
• D19: Implement agent supervisor routing sales -> booking.
• D20: Cap run length, prevent duplicate tasks.
• D21: Failure, cancellation and replay testing.
Exit criterion: Exit: a task survives async execution and returns a traceable result.

WEEK 4 | Composio + approvals
• D22: Set up Composio and connection initiation.
• D23: Connect Gmail with the least privilege available.
• D24: Connect Google Calendar and list availability.
• D25: Implement draft generation and approval objects.
• D26: Approval inbox with exact immutable action preview.
• D27: Execute approved Gmail send/calendar booking and capture receipts.
• D28: Test rejection, expired approvals, revoked connections and duplicate clicks.
Exit criterion: Exit: end-to-end real task executes only after owner approval.

WEEK 5 | Product experience
• Build overview metrics and agent performance cards.
• Add user-friendly error states and reconnection paths.
• Add basic organization member roles and invitations if time allows.

AgentOS | Build-ready MVP blueprint | Oct 2026

Page 7

• Add notifications for approval requests.
• Add a template gallery limited to validated templates.
Exit criterion: Exit: a nontechnical user can navigate and recover from errors.

WEEK 6 | Stripe + hardening
• Build test-mode checkout and Customer Portal.
• Add verified webhook handler, subscriptions and entitlement guard.
• Add abuse control: task quotas, Gemini rate limits, tool caps.
• Add safe error reporting, monitoring and backups/export plan.
• Run security tests for organization isolation and dangerous tool calls.
Exit criterion: Exit: plans enforce limits and common security failures are covered.

WEEK 7 | Customer pilots
• Recruit 3-5 pilot service businesses.
• Observe users completing the lead-to-booking workflow.
• Record success rate, intervention rate, minutes saved and failure types.
• Fix the top three usability / reliability issues.
• Ask directly whether they would pay and at what monthly price.
Exit criterion: Exit: documented real-use evidence, not just synthetic demos.

WEEK 8 | Investor-ready materials
• Polish a single golden-path demonstration and a failure recovery demo.
• Prepare 2-minute product video and 10-slide deck.
• Summarize customer discovery, pilots and pricing feedback honestly.
• Show security model, workflow metrics and economics per task.
• Create a targeted list of angel investors and make introductions/outreach.
Exit criterion: Exit: functioning SaaS, pilot evidence and honest funding narrative.

10. First-day exact instructions
• Create a GitHub repository named agentos and a README listing this MVP scope.
• Initialize with: npx create-next-app@latest agentos --typescript --tailwind --eslint --app --src-dir --import-alias
"@/*"
• Install: npm install @supabase/supabase-js @supabase/ssr @google/genai inngest stripe zod lucide-react
• Initialize shadcn/ui using its current CLI instructions and create dashboard shell components.
• Create .env.local (never commit it) with NEXT_PUBLIC_SUPABASE_URL,
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, SUPABASE_SERVICE_ROLE_KEY (server only), GEMINI_API_KEY,
COMPOSIO_API_KEY, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, Stripe price IDs and APP_URL.
• Create migrations for organizations and organization_members; implement Auth and one protected /dashboard
page.
• Write a test that proves another signed-in account cannot access a different organization.

AgentOS | Build-ready MVP blueprint | Oct 2026

Page 8

• Commit your first working build and save screenshots of login, onboarding and dashboard.

Important: Create credentials only when that feature is being implemented. Use dummy/sample records for early
testing. Stripe and Gemini credentials must never appear in browser-side bundles or committed code.

11. Folder layout
src/app/(auth)/login, signup; src/app/(dashboard)/dashboard/*
src/app/api/agents, tasks, approvals, integrations, stripe, inngest
src/components/dashboard, agents, workflows, approvals, billing
src/lib/auth, db, permissions, gemini, composio, stripe
src/lib/agents/supervisor.ts, sales.ts, booking.ts
src/lib/workflows/, schemas/, quotas/, audit/
supabase/migrations/; tests/integration/; tests/security/

12. Testing and launch gates
• Tenant isolation: two different businesses never access each other’s tasks, connections or invoices.
• Writes require approvals: no unapproved send, booking, deletion or payment action.
• Approval integrity: edited action arguments invalidate approval; double-clicks do not duplicate actions.
• Prompt injection: malicious text inside received email cannot bypass tool permissions.
• Webhook reliability: duplicate Stripe event results in one database transition.
• Billing limits: downgrades, cancellation, late payment, trial expiration and reactivation work.
• Run failure: API timeouts, quotas and revoked OAuth credentials produce visible, recoverable states.
• Performance: task dashboard loads fast enough on mobile; free-tier resource use is measured.
• Privacy: do not send sensitive customer data to free-tier Gemini without ensuring acceptable terms and informed
data handling.

13. Sample economics and funding proof
Track actual infrastructure cost per completed workflow. For each pilot, record: inbound inquiries handled, replies
approved, bookings confirmed, failure rate, human review time and customer-reported value. Use these to test
$29 and $99 pricing; do not treat proposed pricing as validated revenue.
A credible seed narrative: “We help service businesses supervise AI workers that safely complete lead-to-booking
operations across existing tools. We have a working product, real integrations, measurable completion rates and
early users.” Avoid claiming proprietary AI models or proprietary integrations unless you actually develop them.

14. Official references and caveats
• Composio pricing and limits: https://composio.dev/pricing
• Composio platform documentation: https://docs.composio.dev/
• Gemini pricing and free-tier data-use terms: https://ai.google.dev/gemini-api/docs/pricing
• Stripe age/account guidance: https://support.stripe.com/questions/can-i-use-stripe-if-i-am-under-18

AgentOS | Build-ready MVP blueprint | Oct 2026

Page 9

• Stripe developer documentation: https://docs.stripe.com/
• Supabase documentation: https://supabase.com/docs
• Inngest documentation: https://www.inngest.com/docs
Free tiers and service terms change. Check the official pages before enabling production access. “$0” means a carefully limited
prototype, not a guarantee that all live customer operations will remain free. The eight-week timeline is an estimate, not a funding
commitment.

AgentOS | Build-ready MVP blueprint | Oct 2026

Page 10

