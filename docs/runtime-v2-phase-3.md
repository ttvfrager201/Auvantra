# Runtime v2 Phase 3

Branch `runtime-v2-phase-3` starts at `a0b28e4`. The deterministic executor and receipt judge can call an injected gateway. All provider traffic in the automated suite uses fakes.

## Accounting and recovery

| Last committed operation | What the next worker can do |
| --- | --- |
| Reservation | Resume the exact reserved request. Cancellation of a terminal run releases unused reservations and work credits. |
| Dispatch marker and ledger entry | Treat missing evidence as an unknown outcome, including a crash before the socket write. Another worker cannot resend the attempt. |
| Settlement | Reuse the durable answer or failure. A replacement worker can finish the external effect receipt without paying for another generation. |
| Receipt | Phase 2 reuses the receipt. |

The identity covers organization, run, node, operation and ordinal. An input digest detects changes to an operation. A second digest binds the exact model and context variant. The committed dispatch marker precedes provider I/O. Each actual retry, repair and same-tier fallback gets a new ordinal, reservation and ledger entry. An expired lease fences execution writes. Billing reconciliation can settle an identified attempt after the run ends without executing a plan step.

The existing `rt_usage_ledger` stays append-only. Each attempt has a dispatch entry and may acquire an observation and one reconciliation entry. Use the latest event per attempt for costs and count dispatch entries for call counts. The new `rt_spend_attempts` table keeps durable holds and worker-only replay data. The run and billing-period checks include both holds and settled amounts. The database locks the run and serializes budget admission across the organization at READ COMMITTED. Earlier Phase 2 ledger charges also count against available budget.

`rt_credit` calls the same `ai_reserve_allowance` and `ai_settle_allowance` functions as the existing usage-reservation interface. This lets the monetary hold and work-credit hold commit together. A unique attempt key identifies the charge. Settlement uses the recorded work-credit policy snapshot. A known monetary charge can settle independently of a work-credit hold if token counts are still missing.

### Accounting assumptions

- All monetary values use integer millionths of a US dollar. Token rates in configuration are microdollars per million tokens. The request rate is microdollars per request. Charges and credit-purchase fee allocations round up.
- The conservative model quote uses twice the serialized UTF-8 request size plus configured provider framing and the full allowed completion. Reasoning fits inside that completion allowance. The input quote uses the highest applicable normal, cache-read or cache-write ceiling. Endpoint-specific ceilings, framing, capabilities and effective purchase fee must be reviewed against the operator's actual contract.
- A reported cost takes precedence. An estimate requires a matching model and sufficient usage and pricing detail. Input includes both cache categories. Output includes reasoning. A missing category needed to distinguish prices leaves the estimate unknown.
- The existing catalog's `cost_micros` is a tool ceiling. A trusted adapter may return `Evidence.costMicros` separately from tool output. A configured per-call rate, keyed by the JSON tuple of toolkit, tool and version in `integrationRates`, supplies an estimate. Unknown cost retains the hold, including after a successful tool receipt. A zero legacy catalog default alone supplies no price evidence.
- A transport can positively identify an unbilled rejection. The OpenRouter transport conservatively treats errors without billing evidence as unknown. An uncertain capacity response can use a separate, still-affordable same-tier attempt. A response with `Retry-After` ends the operation and preserves the hold.
- Reconcile using `reconcileBilling(db, org, attemptId, observation)` with authoritative evidence. Repeating the same reconciliation preserves the single billing settlement. Provider-side invoice retrieval and a scheduled reconciliation job are outside this phase.

## Configuration and commands

`rt_routing_policy` holds immutable numbered versions per org. New operations select the latest version. An existing operation pins its routing and pricing version. Current monetary caps also apply to new reservations. The example file uses placeholder IDs, illustrative ceilings and zero budgets.

```sh
npm run runtime:gateway:validate -- docs/runtime-v2-gateway.example.json
npm run runtime:gateway:validate
npm run runtime:margin -- statement.json
```

The first command validates a local configuration file offline. The second validates the installed organization policy using `RUNTIME_DATABASE_URL`, `RUNTIME_ORG_ID` and `RUNTIME_MEMBER_ID`. The capability list is the operator's reviewed snapshot. The command validates its consistency. Pin a concrete endpoint for each model, including any fallback. Configure reasoning effort only for an endpoint declaring support. Enable `cacheStatic` only where the endpoint supports the cache-control request field.

The margin command uses a read-only database transaction and requires full ledger visibility. Supply actual recognized revenue, payment fees, allocated credit-purchase fees, allocated infrastructure and other operating costs for every plan, including free and inactive subscribers. The reporting interval selects billing-period start dates with an exclusive end. `PLAN_LIMITS` provides plan prices and included credits. For example, the following incomplete statement produces unknown financial results:

```json
{"start":"2026-11-01","end":"2026-12-01","closedAndReconciled":false,"financials":[
  {"plan":"free","revenueMicros":0,"paymentFeesMicros":null,"infraMicros":null,"otherOperatingMicros":null,"purchaseFeesMicros":null}
]}
```

The target is 85%. A target determination requires a closed, reconciled period, actual financial inputs, assigned usage, known provider costs, and positive revenue. Free-tier consumption appears as a dollar contribution. Historical rows without a plan appear in `unassigned` and prevent a target determination.

The separate spending command is `npm run test:runtime:openrouter -- --cap-micros <positive-integer>`. It requires a dedicated, migrated loopback PostgreSQL database, the same org/member variables, `OPENROUTER_API_KEY`, `RUNTIME_RUN_ID` and `RUNTIME_WORKER`. Prepare a claimed run with request key `openrouter-contract` and a step named `contract`. Use a reviewed policy with a real model and a quote that fits the explicit cap. The command uses one metered structured generation. Reusing the operation reuses its persisted outcome. The live command is separate from CI.

## Differences from the architecture document

- The contract uses automatically supplied usage. The older `usage.include` switch is deprecated. Reasoning continuation details and tool-call IDs travel with the assistant message, and cache reads and writes are recorded separately. [Usage accounting](https://openrouter.ai/docs/cookbook/administration/usage-accounting) · [Reasoning](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens) · [Tool calling](https://openrouter.ai/docs/guides/features/tool-calling) · [Prompt caching](https://openrouter.ai/docs/guides/best-practices/prompt-caching)
- The transport pins one endpoint, disables automatic provider fallback, and requests support for supplied parameters. The runtime owns fallback reservations. A stream must finish with a complete event sequence. [Provider routing](https://openrouter.ai/docs/guides/routing/provider-selection) · [Streaming](https://openrouter.ai/docs/api_reference/streaming) · [Error contract](https://openrouter.ai/docs/api_reference/errors-and-debugging) · [Structured outputs](https://openrouter.ai/docs/guides/features/structured-outputs)
- The implementation preserves the Phase 2 LLM effect identity `test_gateway/chat/1` so persisted receipts remain valid. Old plans' tier hints map to extraction or planning. New plans can specify a typed purpose. The judge rechecks the same receipt set inside the final transaction after the model call.
- Monetary holds require a new table alongside the existing append-only ledger. Repository billing RPCs, the org's billing period, and `PLAN_LIMITS` supply the actual entitlement and reporting conventions. Runtime model and tool pricing is independent of subscription prices.

## Files

| Change | Paths |
| --- | --- |
| Gateway, provider and accounting | `src/lib/runtime/gateway/{types,policy,openrouter,chat,accounting,margin,cli}.ts` |
| Executor integration | `src/lib/runtime/{dispatch,effects,executor,plan,verifier}.ts` |
| Database | `supabase/migrations/202612120005_runtime_v2_gateway.sql` |
| Tests | `tests/runtime/{gateway.test,openrouter.test,phase2.test,fakes,harness}.ts`, `tests/runtime/fixtures/gateway.ts` |
| Commands and operator docs | `package.json`, `docs/runtime-v2-gateway.example.json`, `docs/runtime-v2-phase-3.md` |

## Acceptance and regression tests

- `Routine requests route to Haiku; complex planning routes to Sonnet`
- `Escalation is bounded and preserves verified context; invalid structured output receives one repair`
- `Authentication, permission, connection and capacity failures do not trigger intelligence escalation`
- `Retries and fallback attempts are separately metered; duplicate ledger events do not double-charge usage`
- `Cached and reasoning tokens are accounted for without duplication; reported, estimated and unknown costs stay distinct`
- `Concurrent reservations on distinct runs cannot spend the same organization budget`
- `Unknown provider outcomes retain reservations until idempotent reconciliation`
- `Crash after reserve, dispatch or settlement resumes without double dispatch`
- `Cancellation and timeout after dispatch retain billing holds; pre-cancel never dispatches`
- `Margin includes free consumption, actual fees and unpriced outcomes`
- `Crash after provider success before settlement retains the hold and fences the old worker`
- `Terminal cancellation releases a crashed pre-dispatch reservation`
- `Degradation retains required context, schema and tools while removing optional work`
- `Integration attempts retain unknown costs and use configured unit rates or provider evidence`
- `An unpriced capacity failure holds its budget before any same-tier fallback`
- `Native tool-call IDs and reasoning continuation survive normalization and the next request`
- `Streaming reassembles split calls, preserves signed metadata, and rejects interrupted responses`
- `A14 budget exhaustion prevents further dispatch and returns verified partial results`

Existing A3 and A7 still assert zero model calls for map and pagination. A4, A5, A6, A8, A9, A10, A11 and A12 remain in the normal runtime suite with the existing DAG, concurrency, approval, idempotency and append-only tests.
## Verification boundaries

The PGlite harness runs the runtime migrations and the existing credit reserve and settle function bodies with fixture memberships, plans and balances. The crash tests inject failures at commits, replace the worker lease, and check provider call counts, holds and ledger entries. The existing Phase 1–2 tests also terminate child workers during integration tool calls. Multi-connection PostgreSQL contention and deployment of the new migration to a full Supabase database remain unverified.

OpenRouter wire tests use synthetic HTTP and SSE responses. Model availability, actual endpoint rates and capabilities, provider-native tokenization and caching behavior, upstream cancellation, and invoice reconciliation require operator evidence. The paid contract command was left unexecuted. No live OpenRouter, Composio or Stripe calls were made. Margin tests use synthetic financial statements. No production financial statement or realized contribution margin was verified.

`npm.cmd run typecheck` exited 0. `npm.cmd run test:runtime` exited 0 with 55 passed, 0 failed and 0 skipped. `npm.cmd run runtime:gateway:validate -- docs/runtime-v2-gateway.example.json` exited 0 for the offline example. During implementation the first harness run exposed a fixture SQL delimiter error. A later regression test exposed two fake models sharing the same mutable price configuration. Both fixtures were corrected before the final suite.

`npm.cmd run build` on the final source compiled and generated all 31 static pages, then exited 1 on the Next.js 16.4.3 security advisory. The identical command exited 0 on retry with the advisory visible. The dependency upgrade remains outstanding.
