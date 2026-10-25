# Gemini chat

The existing Agent Chat and compact assistant use `POST /api/chat`, streamed as newline-delimited JSON. `GET /api/chat` lists the current user's conversations; `GET /api/chat?conversationId=…` loads up to 200 recent messages. PATCH renames and DELETE removes a conversation. Responses become durable before the stream emits `done`.

## Setup

1. Apply `supabase/migrations/202610250001_chat_memory.sql` after the existing migrations. With an authenticated linked Supabase CLI, run `npx supabase db push --linked`. Alternatively, apply the migration in your project's SQL Editor.
2. Set `GEMINI_API_KEY` in `.env.local` (server only) and `GEMINI_MODEL=gemini-3.1-flash-lite`.
3. Restart Next.js and sign in. Chat no longer depends on the simulator's `ENABLE_GEMINI` flag.

Gemini 3.1 Flash-Lite is listed with a free tier in Google's pricing documentation: https://ai.google.dev/gemini-api/docs/pricing. The app never falls back to another model or provider. Use a free-tier Google project: selecting a model with free-tier availability cannot override billing enabled in your Google account.

## Behavior and boundaries

Supabase stores conversations and messages under RLS scoped to both the user and workspace membership. Each conversation belongs to one agent. The API reloads its current instructions, description, personality, and responsibilities from Supabase for every send. Saved instructions remain editable using the existing employee editor; the additional profile fields can also be set in Supabase. New agents use their selected role's behavior when these fields are empty.

Only saved history enters model context (up to 24 messages and an 18,000-character input/history budget). The assistant has no application tools in chat and cannot execute external actions. The existing task simulator remains separate.

A request UUID makes retrying a completed turn return its saved reply. A database row lock and a 90-second lease prevent overlapping generations. A disconnected browser can recover a completed reply by reloading; a failed or interrupted user message can be retried using its original request ID. If a server process crashes, wait for the lease to expire before retrying. Token counts, including total usage when supplied, are stored on completed assistant messages. The UI shows the latest 100 conversations and 200 messages per conversation; older rows remain stored.

## Manual acceptance check

- Sign in, send a message, and confirm streamed text, Enter/Shift+Enter, and double-click protection.
- Reload and resume; create another conversation, rename it, and delete it.
- Switch agents with different saved instructions and confirm different behavior.
- Simulate a provider failure and use Retry; confirm only one persisted user/assistant pair per request ID.
- Sign in as another user (including in the same workspace) and confirm private chats are hidden.

Automated validation: `npm test`, `npm run typecheck`, `npm run build`; SQL coverage: `supabase/tests/chat-memory.sql` after all migrations.

Google may still list an older model while rejecting generation for new users. On October 25, 2026, this project received a 404 for Gemini 2.5 Flash; Gemini 3.1 Flash-Lite successfully streamed a live test response. Older 2.5 Flash models remain allowed for accounts with access. No automatic model fallback is used.
