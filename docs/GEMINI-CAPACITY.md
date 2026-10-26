# Gemini capacity and failover

All production Gemini generation goes through `geminiConfig()` → managed router → shared scheduler → the existing Google SDK. Chat streaming, structured agent chat and optional simulator drafting use the same scheduler. There are no other AI providers. Every model generation round, including Composio follow-ups and failed provider attempts, reserves one request before its SDK call; SDK transport retries are disabled.

## Keys and project identity

```dotenv
GEMINI_API_KEY_1=
GEMINI_API_KEY_2=
# Backward compatible: the existing key can remain here.
GEMINI_API_KEY=
GEMINI_API_KEY_1_PROJECT=
GEMINI_API_KEY_2_PROJECT=
# Optional configured-key order, e.g. 2,1 to prefer the second connection.
GEMINI_KEY_PRIORITY=
GEMINI_API_KEY_PROJECT=
# Optional OAuth access token with API Keys API lookup permission.
GEMINI_PROJECT_LOOKUP_ACCESS_TOKEN=
```

Project fields must be canonical numeric Google Cloud project **numbers**, not display names or project IDs. Obtain these from Google Cloud/AI Studio. Configured mappings are administrator assertions and are identified as such in AI Usage. With an OAuth token, AgentOS calls Google's `keys:lookupKey` and verifies the parent project number; contradictory mappings fail closed. The Gemini key itself does not grant permission to inspect Cloud key ownership. Never infer project identity from a key's characters. Lookup results are cached for five minutes; OAuth credentials must be renewed by the operator.

Keys verified/configured to the same project share all model counters. Distinct mapped projects have separate quotas. If **any** key has an unresolved project, the entire key set shares a single conservative pool, because an unresolved key might belong to any configured project. Previously recorded usage is carried conservatively when project mappings change. No quota is multiplied by key count. Duplicate key strings are removed. When numbered Key 1 is populated, a different legacy `GEMINI_API_KEY` is retained for backward compatibility but is not silently added as a third credential. The legacy key fills the primary slot when Key 1 is absent. The legacy comma-separated `GEMINI_FALLBACK_API_KEYS` setting remains supported; corresponding canonical project numbers can be supplied with `GEMINI_FALLBACK_KEY_PROJECTS`.

All keys, lookup credentials and SDK clients remain server-only. Quota storage contains fingerprints, counts and safe error categories, never key strings, SDK clients, conversations or retrieved business records. AI Usage shows fingerprints and masked project identifiers.

## Models and limits

Defaults use the administrator-provided AI Studio limits:

| Model ID               | RPM |    TPM | RPD |
| ---------------------- | --: | -----: | --: |
| gemini-3.5-flash-lite  |  15 | 250000 | 500 |
| gemini-3.1-flash-lite  |  15 | 250000 | 500 |
| gemini-3.8-flash       |   5 | 250000 |  20 |
| gemini-3-flash-preview |   5 | 250000 |  20 |
| gemini-2.5-flash       |   5 | 250000 |  20 |
| gemini-2.5-flash-lite  |  10 | 250000 |  20 |

These IDs were returned by the configured key's installed SDK model-list endpoint. In particular, Gemini 3 Flash uses `gemini-3-flash-preview`. Listing a model does not prove that a specific project has nonzero generation quota.

```dotenv
GEMINI_MODEL_PRIORITY=gemini-3.1-flash-lite,gemini-3.5-flash-lite,gemini-3.8-flash,gemini-3-flash-preview,gemini-2.5-flash,gemini-2.5-flash-lite
# Optional overrides; zero in any dimension disables that model.
GEMINI_MODEL_LIMITS='{"gemini-3.8-flash":{"rpm":0,"tpm":0,"rpd":0}}'
GEMINI_QUOTA_SAFETY=0.8
GEMINI_MAX_CONCURRENT=2
GEMINI_MAX_QUEUE=100
GEMINI_QUEUE_WAIT_MS=25000
GEMINI_REQUEST_TIMEOUT_MS=30000
```

The new `GEMINI_MODEL_PRIORITY` replaces the older `GEMINI_MODEL`/`GEMINI_FALLBACK_MODELS` selection policy. All six models are considered by default in the requested order. Changing keys does not add capacity within a project. Limits are supplied by the operator, not inferred from historical dashboard peaks; configure them for the lowest limits of the projects using this deployment if tiers differ.

RPM and TPM use rolling 60-second reservations at 80% of configured capacity: 15 RPM becomes 12, 5 becomes 4, and 10 becomes 8. Daily requests retain the configured RPD ceiling. Default smoothing additionally spaces a 12-RPM project/model by five seconds, preventing boundary bursts. Short pacing waits keep the preferred model instead of unnecessarily spending lower-tier daily quotas. `GEMINI_SMOOTH_RPM=false` disables pacing for deployments that deliberately want the rolling-window limit alone. The scheduler chooses the earliest available model/project in priority order, skipping daily-exhausted, disabled or cooling routes. If none is ready but capacity can recover, requests join a shared FIFO queue within the configured wait/deadline. Global concurrent inference is capped, including across independent projects. Abandoned queue entries and execution leases expire.

Token estimates include serialized context, system instructions, tool declarations and expected output. Reservations use a conservative UTF-8 estimate and are reconciled against SDK total usage, including thought tokens when only component counts are available. Unknown outcomes retain their reservations. Completed token accounting stays in the rolling window from completion, conservatively covering long requests. Older dialogue is dropped before the current question and current tool ledger; exceptionally large tool results are shortened structurally. Unbounded context is rejected before a provider request. No additional Gemini summarization calls consume quota.

## Shared storage

Single-host default:

```dotenv
GEMINI_DEPLOYMENT_MODE=single
GEMINI_LIMITER_BACKEND=sqlite
```

SQLite uses `BEGIN IMMEDIATE` transactions in the existing persistent `AGENTOS_DATA_DIR` database. Multiple processes on that **same host and same database file** share atomic counters. Keep the data directory persistent. Separate disks/containers do not share this database.

Multiple hosts, containers or serverless replicas:

```dotenv
GEMINI_DEPLOYMENT_MODE=distributed
GEMINI_LIMITER_BACKEND=redis
GEMINI_REDIS_REST_URL=https://your-shared-redis-rest-endpoint
GEMINI_REDIS_REST_TOKEN=
GEMINI_REDIS_NAMESPACE=agentos:gemini:quota:v1
```

The Redis adapter supports the Upstash-compatible REST command protocol. A Lua compare-and-set atomically commits each state transition across replicas; contention retries are bounded and jittered. Every replica using the same Google projects must use the same Redis namespace. Configure durable Redis storage and a non-evicting quota namespace; losing limiter storage cannot reconstruct usage already consumed at Google. No in-memory limiter or automatic local fallback is used on Redis errors. Distributed mode and detected Vercel/Lambda runtimes reject SQLite. Other multi-replica hosts must explicitly set distributed mode. No new database migration is needed for SQLite; its isolated quota table is created automatically.

## Provider limits and safe continuation

429 errors retain the actual attempted request count. `QuotaFailure` daily dimensions mark the project/model unavailable until its next Pacific reset. Explicit zero-quota responses disable that project/model for the day. RetryInfo delays and Retry-After headers establish shared cooldowns. Other transient failures use exponential cooldowns with jitter, capped at 60 seconds before any longer provider-required delay. Individual routes have at most two attempts per generation request; retries must pass the scheduler again. Invalid requests and application validation failures are not retried. Revoked/forbidden credentials are blocked without disabling other keys in their shared project; unavailable model IDs receive a temporary project/model block.

Daily counters are keyed to `America/Los_Angeles`; resets use the next local midnight and account for 23- and 25-hour daylight-saving days. Provider totals may exceed local estimates when another application uses the same project. Google remains authoritative; the limiter cannot promise that external traffic will never cause a 429. Daily blocks are not retried in a loop.

A model/project switch between tool rounds converts earlier opaque thought signatures and native calls into a factual text ledger containing the actual tool requests and results. Newly generated native signatures remain intact. System instructions, current user input, agent configuration, tool declarations and actual execution results are retained. The Composio execution loop is never restarted by inference failover. Existing exact-argument execution claims, explicit write approvals and unknown-outcome protection remain in force. Partial streams are never replayed after delivery, so a mid-stream transport failure returns a useful error rather than duplicated text or actions.

## AI Usage

Workspace owners can open **Settings → AI Usage**. An optional `GEMINI_ADMIN_USER_IDS` comma-separated allowlist further restricts access to deployment administrators. The API independently checks authorization; members cannot retrieve the aggregate counters. The section shows deployment-wide model/project availability, active route, requests today/remaining, RPM/TPM and safety targets, queue depth, Pacific reset time and sanitized rate-limit/fallback events. It contains no per-customer records or prompts. Refresh is manual and every 15 seconds. “Requests remaining” is a local estimate; a Google-reported daily block shows zero available until reset.

## Tests

`npm test` includes quota exhaustion, same/different/unknown project identity, Cloud key lookup, zero quotas, shared SQLite connections, Redis REST CAS contention and fail-closed errors, concurrency leases, Pacific DST boundaries, RetryInfo/Retry-After, token reservation/reconciliation, context trimming, secret exclusion and multi-step Composio continuation without duplicate execution. Browser checks use `npx playwright test --config=playwright.renderer.config.ts`.

The Redis tests simulate its REST/CAS protocol; they do not require or certify a live production Redis deployment. Provider quota tests use fixtures and fake clocks rather than consuming daily quotas. Live model discovery and a minimal scheduled streaming smoke test are separate checks.

Primary references: [Google quota and reset rules](https://ai.google.dev/gemini-api/docs/rate-limits), [Cloud key lookup](https://docs.cloud.google.com/api-keys/docs/get-info-api-keys), [Gemini 3.8 Flash](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash), [Gemini 3 Flash API ID](https://ai.google.dev/gemini-api/docs/models/gemini-3-flash-preview).

## Changed-file map

- Backend modules added: `src/lib/gemini/config.ts`, `projects.ts`, `time.ts`, `state.ts`, `store.ts`, `scheduler.ts`, `context.ts`, `failure.ts`, `router.ts`, and `runtime.ts`.
- Gemini wiring updated: `src/lib/gemini.ts`, `src/lib/gemini-routing.ts`, `src/lib/agent-chat.ts`, `src/lib/workflow.ts`, and `src/app/api/chat/route.ts`.
- Usage API/UI added or updated: `src/app/api/ai-usage/route.ts`, `src/components/ai-usage.tsx`, `src/components/dashboard.tsx`, `src/app/dashboard/settings/page.tsx`, `src/app/dashboard/layout.tsx`, and `src/app/dashboard/ai-usage.css`.
- Configuration/documentation: `.env.example`, local ignored `.env.local`, `README.md`, `docs/GEMINI-CHAT.md`, and this guide. Existing connected-account credentials and authentication are unchanged.
- Tests added: `tests/gemini-scheduler.test.ts`, `tests/ai-usage-auth.test.ts`, `tests/support/gemini-quota-worker.ts`, and `tests/renderer/ai-usage.spec.ts`.
