# Auvantra redesign ledger

## Design direction

Official auvantra-mark.svg; Geist Sans throughout. Mineral canvas #eef3f0,
white #fcfdfb, evergreen #205842, sage #e5efe8, ink #20382e, muted #64756c.
Floating single-row navigation above a rounded workspace. Alex's command area
is the focal point; real work and decisions follow. No decorative metrics.

## Route / feature inventory

- /dashboard: real jobs, connected apps, workforce, Alex command
- /dashboard/chat: conversation, Markdown, tools, history dialog, apps dialog
- /dashboard/agents and /dashboard/agents/[id]: directory, profile tabs, creation/edit
- /dashboard/workflows: jobs, creation, scheduling, approvals, execution/results
- /dashboard/automations: existing Workflows engine, separate destination (new alias)
- /dashboard/integrations: discovery, accounts, OAuth, permissions, disconnect
- /dashboard/billing: Stripe plans/portal, usage, invoices, diagnostics
- /dashboard/settings: workspace business configuration
- /login, /signup, /onboarding: authentication and workspace setup
- /integrations, /integrations/complete: redirects / OAuth return state
- /admin/billing: owner administration
- /design/[[...section]]: legacy fictional design preview; redirect to real product
- /, /about, /features, /pricing, /contact, /billing-policy: public marketing

## Shared components and boundaries

WorkspaceFrame; AgentChat; ChatConversations; ChatIntegrations; EmployeeDirectory;
Jobs; WorkStory; JobAuthorization; JobScopeApproval; CampaignReview;
CampaignDelivery; UniversalToolResult; Workflows; Integrations; WorkspaceControls;
BusinessSettings; AuthForm; OnboardingForm; Radix dialogs/dropdowns/buttons.
API contracts: agents, jobs, workflows, integrations, chat/conversations, billing,
auth, business. Preserve handlers, permission checks and all execution services.

## Progress

- [x] Route and component inventory; local Next.js CSS and layout guides read
- [x] Reference inspected; original visual direction established
- [x] Floating navigation and rounded shell; official logo; theme and account menu
- [x] Workspace command area, real workforce, attention, active and completed work
- [x] Alex chat identity, status, history, app access, readable messages, floating composer
- [x] Employee directory and profile tabs; validated two-step create and remove dialogs
- [x] Searchable and filterable job queue, job detail and readable approval content
- [x] Dedicated Automations destination; existing workflow editor, approvals and history retained
- [x] Connected app discovery and account settings; long employee permission list scrolls
- [x] Billing, workspace settings, authentication and shared form/dialog styling
- [x] Desktop, tablet and phone layouts; reduced-motion and focus treatment
- [x] Route rendering checks and responsive browser screenshot pass
- [ ] External OAuth and Stripe transactions require connected account testing
- [ ] Next.js 16.4.3 security advisory: framework build emits an upgrade recommendation

The original Next.js build compiled and generated routes. It then stopped at the
installed-version security advisory; rerun after the suggested security upgrade.
The framework version has not been changed as part of this UI pass.
