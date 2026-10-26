# Gemini chat

The existing Agent Chat and compact assistant use `POST /api/chat`, streamed as newline-delimited JSON. `GET /api/chat` lists the current user's conversations; `GET /api/chat?conversationId=…` loads up to 200 recent messages. PATCH renames and DELETE removes a conversation. Responses become durable before the stream emits `done`. The client treats `done` as completion immediately; refreshing the conversation list does not keep the composer locked.

## Setup

1. Apply `supabase/migrations/202610250001_chat_memory.sql` after the existing migrations. With an authenticated linked Supabase CLI, run `npx supabase db push --linked`. Alternatively, apply the migration in your project's SQL Editor.
2. Set `GEMINI_API_KEY` in `.env.local` (server only) and the key/project and quota settings in [Gemini capacity](GEMINI-CAPACITY.md).
3. Restart Next.js and sign in. Chat no longer depends on the simulator's `ENABLE_GEMINI` flag.

Gemini now uses project-aware capacity scheduling and the six-model priority list in [Gemini capacity and failover](GEMINI-CAPACITY.md). Configure numbered or legacy keys, canonical project mappings, model limits and shared storage there. The default preference is `gemini-3.1-flash-lite`, then `gemini-3.5-flash-lite`; every actual model generation request passes through atomic RPM/TPM/RPD reservations. `GEMINI_MODEL_PRIORITY` replaces the earlier manual primary/fallback-model selection policy.

## Behavior and boundaries

Supabase stores conversations and messages under RLS scoped to both the user and workspace membership. Each conversation belongs to one agent. The API reloads its current instructions, description, personality, and responsibilities from Supabase for every send. Saved instructions remain editable using the existing employee editor; the additional profile fields can also be set in Supabase. New agents use their selected role's behavior when these fields are empty.

Only saved history enters model context (up to 24 messages and an 18,000-character input/history budget). Gemini can now discover the signed-in user's connected apps, look up their real Composio tool capabilities, and recommend apps from the full catalog. A bounded function-calling loop exposes six server-validated tools: `list_connected_apps`, `discover_app_tools`, `get_app_tool_schema`, `execute_app_tool`, `find_workflow_apps`, and `show_app_connections`. Discovery only queries toolkits belonging to that user's active connections; an empty connection list never becomes an unrestricted search. Alex can execute real tools across connected Composio apps, including reading Gmail messages and listing GitHub repositories. Execution requires prior tool discovery and its exact input schema. The server rechecks active private accounts immediately before each call, pins the tool version, and supplies the user and account IDs itself. Multiple active accounts for one app are rejected rather than guessed. Only user-requested actions should run; content retrieved from apps is untrusted. Genuine app responses feed back into Gemini, and expandable receipts show completed/failed status and a bounded data preview. The existing task simulator remains separate.

Recommended apps appear as interactive cards. Clicking a card opens an app dialog; its Connect button starts OAuth in a separate window. The current conversation and draft stay open. The dialog polls a server endpoint scoped to the same user and verifies the returned account ID before marking an app connected. Popup callbacks use `/integrations/complete` on the public app URL. If a popup is blocked, the dialog offers a direct link. The header's Apps button opens the searchable catalog without leaving chat.

Assistant text, app cards, and action receipts are saved together as a versioned content envelope in the existing messages column. The API decodes cards when replaying or loading messages; only plain conversation text enters model history. Older plain-text messages remain compatible. No additional database migration is required. Calls are bounded to twelve tool calls and seven model rounds per turn, with a shared 50-second response deadline and accumulated token usage. Model attempts default to 30 seconds so a healthy but slower model can return; model failures move fresh alternatives ahead of retries. Browser response handling has a separate 65-second deadline and supports cancellation even while waiting for headers or the next stream chunk.

A request UUID makes retrying a completed turn return its saved reply. A database row lock and a 90-second lease prevent overlapping generations. The Stop button cancels the browser request and calls `POST /api/chat/stop` with the exact agent, conversation, and request IDs. The endpoint verifies ownership, aborts the running turn, preserves its partial reply when available, records a durable stop marker, and releases only that request’s lease before the composer allows another send. The stop marker also prevents a delayed send from starting after cancellation. A disconnected browser can recover its saved partial or completed reply by reloading; a failed or interrupted user message can be retried using its original request ID. If a server process crashes, wait for the lease to expire before retrying. Token counts, including total usage when supplied, are stored on completed assistant messages. The UI shows the latest 100 conversations and 200 messages per conversation; older rows remain stored.

## Manual acceptance check

- Sign in, send a message, and confirm streamed text, Enter/Shift+Enter, and double-click protection.
- Reload and resume; create another conversation, rename it, and delete it.
- Switch agents with different saved instructions and confirm different behavior.
- Simulate a provider failure and use Retry; confirm only one persisted user/assistant pair per request ID.
- Sign in as another user (including in the same workspace) and confirm private chats are hidden.

Automated validation: `npm test`, `npm run typecheck`, `npm run build`; SQL coverage: `supabase/tests/chat-memory.sql` after all migrations.

## Execution retries and storage

The existing persistent `AGENTOS_DATA_DIR` SQLite database now also stores execution receipts and bounded results in `app_tool_executions`. A claim is written before contacting an app, keyed by workspace, user, conversation, request, tool, and normalized arguments. Retrying the same call reuses its saved result. In-progress or uncertain calls are never automatically resent; transport retries are disabled for execution. A lost response is reported as an unknown outcome, not success. Keep this data directory persistent, and share the same database when running multiple app processes. No Supabase migration is needed.

App responses are size-limited before entering Gemini context; credential-shaped fields are removed. Large responses are explicitly marked as truncated. The model is instructed to request small pages and report failures or empty results honestly.
