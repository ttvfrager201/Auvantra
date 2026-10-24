# Week 1 verification

The Week 1 functional exit criterion is met: a user can sign up, create an organization, enter a protected dashboard, and configure an employee persisted in Supabase.

## Delivered

- Supabase Auth signup/login, email confirmation, session refresh, logout, and retryable onboarding.
- Organizations and membership with RLS, owner/member permission checks, and no client-controlled tenant identity.
- PostgreSQL employee creation, editing, pause/resume, and archive through owner-checked RPCs.
- Atomic per-workspace employee quotas, fixed tool grants, and append-only employee audit records.
- One-time owner import preserves existing local employee IDs, instructions, status, and demo plan. Subsequent requests load the canonical Supabase records; SQLite holds a refreshed simulator mirror.
- Employee cards, create/edit forms, sandbox, and archive control. Open simulator tasks must be finished or cancelled before an employee is archived.
- Portable Node/Docker production build with runtime configuration and persistent simulator storage. The UI uses Next.js, TypeScript, and custom CSS.

## Checks completed

- TypeScript check: passed.
- Unit tests: 12 passed.
- Browser tests against local Supabase Auth/PostgreSQL/REST: 6 passed, including employee CRUD, quota enforcement, persisted edits, and foreign employee write denial.
- `npm run test:rls` against the linked Supabase project: passed. Synthetic Auth users and fixtures across all tenant-scoped tables were rolled back. Checks cover both tenant directions, owner/member/anonymous access, employee mutations, grants, quotas, and append-only audit protection.
- Database migrations 002 (employee storage) and 003 (anonymous function grants) pushed with the Supabase CLI.
- Production Docker image built and deployed as a private preview on port 3300. HTTPS checks verified login 200, protected dashboard redirect, unauthenticated API 401, cross-site denial, and same-origin acceptance. The primary development app remains on port 3000.
- [Production login screenshot](screenshots/week1-production-login.png).

The preview runs in the current development host and is not permanent managed hosting. The same Docker image and environment configuration can be deployed on another Node/Docker host. Task/knowledge/simulator records still need a persistent local volume; their PostgreSQL cutover and live external execution belong to later work.
