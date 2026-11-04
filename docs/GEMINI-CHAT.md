# Gemini chat

The existing Agent Chat and compact assistant use `POST /api/chat`, streamed as newline-delimited JSON. `GET /api/chat` lists the current user's conversations; `GET /api/chat?conversationId=…` loads up to 200 recent messages. PATCH renames and DELETE removes a conversation. Completed responses become durable before `done`. A `continuation` event followed by `done` means a durable checkpoint was handed to the background worker, rather than a completed answer. The client treats `done` as completion immediately; refreshing the conversation list does not keep the composer locked.

## Setup

1. Apply `supabase/migrations/202610250001_chat_memory.sql` after the existing migrations. With an authenticated linked Supabase CLI, run `npx supabase db push --linked`. Alternatively, apply the migration in your project's SQL Editor.
2. Set `GEMINI_API_KEY` in `.env.local` (server only) and the key/project and quota settings in [Gemini capacity](GEMINI-CAPACITY.md).
3. Restart Next.js and sign in. Chat no longer depends on the simulator's `ENABLE_GEMINI` flag.

Gemini now uses project-aware capacity scheduling and the six-model priority list in [Gemini capacity and failover](GEMINI-CAPACITY.md). Configure numbered or legacy keys, canonical project mappings, model limits and shared storage there. The default preference is `gemini-3.1-flash-lite`, then `gemini-3.5-flash-lite`; every actual model generation request passes through atomic RPM/TPM/RPD reservations. `GEMINI_MODEL_PRIORITY` replaces the earlier manual primary/fallback-model selection policy.

## Behavior and boundaries

Supabase stores conversations and messages under RLS scoped to both the user and workspace membership. Each conversation belongs to one agent. The API reloads its current instructions, description, personality, and responsibilities from Supabase for every send. Saved instructions remain editable using the existing employee editor; the additional profile fields can also be set in Supabase. New agents use their selected role's behavior when these fields are empty.

Only saved history enters model context (up to 24 messages and an 18,000-character input/history budget). Gemini can now discover the signed-in user's connected apps, look up their real Composio tool capabilities, and recommend apps from the full catalog. A bounded function-calling loop exposes six server-validated tools: `list_connected_apps`, `discover_app_tools`, `get_app_tool_schema`, `execute_app_tool`, `find_workflow_apps`, and `show_app_connections`. Discovery only queries toolkits belonging to that user's active connections; an empty connection list never becomes an unrestricted search. Alex can execute real tools across connected Composio apps, including reading Gmail messages and listing GitHub repositories. Execution requires prior tool discovery and its exact input schema. The server rechecks active private accounts immediately before each call, pins the tool version, and supplies the user and account IDs itself. Multiple active accounts for one app are rejected rather than guessed. Only user-requested actions should run; content retrieved from apps is untrusted. Genuine app responses feed back into Gemini, and expandable receipts show completed/failed status and a bounded data preview. The existing task simulator remains separate.

Recommended apps appear as interactive cards. Clicking a card opens an app dialog; its Connect button starts OAuth in a separate window. The current conversation and draft stay open. The dialog polls a server endpoint scoped to the same user and verifies the returned account ID before marking an app connected. Popup callbacks use `/integrations/complete` on the public app URL. If a popup is blocked, the dialog offers a direct link. The header's Apps button opens the searchable catalog without leaving chat.

Assistant text, app cards, and action receipts are saved together as a versioned content envelope in the existing messages column. The API decodes cards when replaying or loading messages; plain conversation text plus bounded, explicitly partial saved observations enter model history. Older plain-text messages remain compatible. No additional database migration is required. Preparation and execution have separate budgets: six preparation rounds, six execution rounds and twelve execution calls across continuation slices. The HTTP safety deadline remains 50 seconds; chat model attempts request at most 12 seconds and remain governed by the existing scheduler and quotas. Model failures move fresh alternatives ahead of retries. Browser response handling has a separate 65-second deadline and supports cancellation even while waiting for headers or the next stream chunk.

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


## Prepared read tools and durable continuation

Before Gemini generates, chat checks live connections and employee permissions, loads authorized toolkit metadata, ranks capabilities locally and supplies a small set of verified read schemas as direct functions. Metadata is cached per toolkit to avoid a combined provider result cap hiding another toolkit. Schemas returned in metadata are reused when their exact version is known; a separate schema lookup remains available. This removes connection/discovery/schema model round trips for prepared reads. Generic discovery remains available for other capabilities.

The bounded five-minute metadata cache is scoped to organization, user, employee, active account fingerprint and permission rows. Each request checks fresh connection state and permission rows; changes invalidate the previous scope. No credentials, live app results or authorization decisions are cached there. Execution still resolves live credentials, current permissions and exact versions, and uses the existing executeOnce and approval checks. Equivalent arguments (including reordered JSON keys) reuse task-local outcomes, including failures. Validation precedes memo lookup, so identity overrides cannot hit a cached safe operation.

Completed results enter Gemini as compact factual evidence, with identifiers, timestamps, status and pagination retained preferentially. UI presentation is separate. Reduction is explicitly marked partial; omitted records cannot prove no change. The original question and tool ledger survive context trimming.

At a safe boundary after 30 seconds, chat saves its working context, counters, receipts and tool memo to `chat_continuations` in the existing shared SQLite database. The 50-second HTTP deadline can hand off the last saved checkpoint as well. The browser polls the owned conversation for completion; checkpoints also survive browser/process restarts. The existing workflow worker consumes chat checkpoints in bounded 45-second slices, renews the conversation lease and revalidates membership, active employee, conversation ownership and request identity. It uses the same managed Gemini quota scheduler and app execution guard. Background continuation permits reads only; writes stay in the interactive approval flow. Stop cancels the checkpoint and records the existing durable stop marker. Attempts and total execution budgets remain bounded.

Deployment requires the web process and `npm run workflows:worker` to share the persistent `AGENTOS_DATA_DIR`. Restart both processes after deploying this change. Worker Supabase credentials remain server-only. No new Supabase migration is required. This uses the existing persistent-host worker architecture, not serverless in-process background promises.

For opt-in live verification, run:

```sh
node --conditions=react-server --env-file-if-exists=.env.local --import tsx scripts/benchmark-chat-readonly.ts --live-reads
```

The script uses a previously authorized workflow identity, verifies current membership/employee, creates isolated chat test conversations and blocks all integration writes. It prints logical Gemini requests, execution/preparation rounds, Composio execution durations, metadata lookup durations and failure phase. It does not approve actions.

Measured on November 2, 2026 against the available authorized integrations (single samples, not a latency guarantee):

| Query | End-to-end | Gemini requests | Execution rounds / app reads | Preparation model rounds |
| --- | ---: | ---: | ---: | ---: |
| Check if I got a sale | 28.234 s | 5 | 4 / 4 | 0 |
| What's new in my Monday account? | 24.300 s | 5 | 4 / 4 | 0 |

All eight final app reads succeeded. The first query populated metadata for nine authorized toolkits; the second reused Monday metadata and performed no remote discovery or schema lookup. No final verification request hit the 50-second deadline. The earlier failed approach spent 41.330 seconds on seven Gemini requests and six preparation rounds with zero app executions: repeated provider searches failed to expose usable tools. A combined toolkit metadata result cap also hid relevant tools; per-toolkit caching fixed that starvation. The sale result was limited to inspected Monday records and did not establish a sale across unchecked apps. Monday results explicitly lacked a comparison baseline.

The two-request simple-sale path is covered by a deterministic regression test with one prepared order read. Live multi-board checks need dependent source retrieval and therefore took five requests. `chat_metrics` and `chat_continuation_metrics` log the request phase before blocking work; `chat_continuation_failed` and `chat_continuation_slice_timeout` identify failure or slice-expiry causes. Latency in those metrics is per HTTP/worker slice; cumulative model/execution counters travel with the checkpoint.
