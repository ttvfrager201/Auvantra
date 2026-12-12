<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Runtime v2 rules
- Scope: Alex and automations only. Do not change the website, dashboard design, billing, auth or Stripe code, except through the facade points named in the architecture doc.
- All new database objects are additive, prefixed rt_, carry org_id, use RLS keyed to public.is_org_member(), and use composite (org_id, id) foreign keys.
- Do not delete or edit the old engines (chat-generation loop, src/lib/mastra, workflows/jobs engines, SQLite stores) until Phase 9.
- No live network calls in tests. Use fakes for OpenRouter and Composio. Use PGlite for unit tests; RLS tests run against local Supabase.
- Never use regex on user text or model output to decide routing, intent or completion. Use typed data and receipts.
- Never log prompts, tool outputs or tokens. Secrets come only from env.
- Every PR must pass npm run typecheck, npm run build and the runtime tests. Report the exact commands and results. Do not claim production readiness or live verification you did not perform.
