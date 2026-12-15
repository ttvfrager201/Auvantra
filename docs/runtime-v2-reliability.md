# Alex tool reliability

Branch `runtime-v2-reliability` starts at local `main` commit `633fb84fca2f14693d826925d764fdaece73fe66`. Verification used synthetic accounts, local databases and fake providers. The migration has only been applied in the local labs.

## Behavior

- Catalog ingestion stores the payload schema and its source shape. The loader also normalizes older catalog rows in memory and retains their original schema for checking compiled workflow fingerprints. Both new and cached tools use the same dispatch path. Local JSON pointers and definitions are resolved without network access. Unresolvable or invalid schemas are reported as anomalies.
- A provider-confirmed read gets a receipt even if its payload fails validation. The same transaction records a bounded `output_schema_warning` containing the tool, version and mismatch category. A confirmed write with invalid output keeps its receipt, stops dependent steps and cannot be replayed. Explicit provider failures still fail.
- Failed attempts persist a classification, HTTP status when available, sanitized provider code, short message, request ID and attempt number. Known codes remain readable. Unknown string codes are fingerprinted because providers can put private values in them. Statusless integration reads can retry once within the execution budget. An uncertain write stays blocked for reconciliation.
- Plain answers reach the conversation. External action reports use receipt-backed operations and projections. A model's free-form assertion is insufficient to establish exactly which actions took place. Missing evidence and provider failures produce ordinary user-facing messages. Operators can inspect detailed criteria and attempt IDs separately.
- T0 and T1 receive a verified workspace inventory scoped to organization, member and agent. Its cache is rechecked against authorized accounts and grants. The summary includes all toolkit names and a bounded sample of accounts and example capabilities. The local `list_capabilities` control pages through grants. Fresh authority checks still apply at dispatch.
- Retrieval groups overlapping reads by toolkit, account, resource and required inputs. Explicit expansion and planning retain access to alternatives. Identical reads in the same native batch share an execution step while each original tool-call ID receives a response.

## Named acceptance tests

| Test | What it checks |
| --- | --- |
| `Confirmed envelope read: GMAIL_LIST_MESSAGES` | Gmail list payload passes and produces a receipt. |
| `Confirmed envelope read: GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID` | Gmail fetch payload passes and produces a receipt. |
| `Confirmed envelope read: SHEETS_GET_VALUES`, `Confirmed envelope read: CALENDAR_LIST_EVENTS`, `Confirmed envelope read: BOOKS_LIST_INVOICES`, `Confirmed envelope read: HN_GET_STORIES` | The same dispatch and validation code handles four additional toolkit-style contracts. |
| `Data-only, missing, invalid, wrapped, nullable and optional response shapes` | Local references, invalid schemas, payload-only contracts, optional and null fields, response wrappers and empty collections. |
| `Catalog check reports every fixture including both Gmail envelope shapes` | The offline CLI emits one classification per tool and an anomaly count. |
| `Single-call T0 answers arithmetic, capabilities and connected apps; second-turn cached tokens reported` | “What is 15% of 240”, “What can you do” and “What apps do I have connected” each deliver the scripted answer in one model call with zero tool calls. The first answer is 36. Also checks the second-turn ledger entry. |
| `Single-call T0 explains how to connect an app with no available accounts` | An empty authorized inventory produces directions to Integrations. |
| `Confirmed read with a mismatched payload produces one receipt and one bounded warning` | The read succeeds and the warning omits private data. |
| `Confirmed write keeps its receipt when the provider changes its response schema` | A confirmed write with an incompatible result is dispatched once and the run is partial. |
| `Unclassified reads retry once and store safe error_detail; failed actions show a plain message` | Two attempts total, persisted diagnostics, safe chat message and no internal node ID. |
| `Provider 404 has a distinct classification and errors never contain raw provider text` | Distinguishes a missing resource, nested errors and transport-level denials. |
| `Missing receipt prevents false completion even when the model claims success` | A typed action report cannot declare success without evidence. |
| `Capability summaries are isolated by workspace, member and current grants` | Separate organizations, workspace peers and revoked grants get their own inventories. |
| `list_capabilities returns a filtered page with no external dispatch` | The local control returns scoped grants and approval requirements. |
| `Overlapping list and search declarations collapse per account while fetch stays reachable` | The candidate set keeps distinct operations and supports expansion. |
| `Latest five emails uses one Gmail list read across overlapping declarations` | The offered catalog excludes the redundant operation. Two identical native requests with distinct IDs still dispatch only once. |
| `Static prefix is marked on the wire and dynamic turns stay outside the breakpoint` | Inspects the serialized OpenRouter request with a fake transport. |
| `Offline per-turn prompt profile for ordinary workspace questions` | Records the prompt components for a reproducible pair of synthetic turns. |

## Prompt measurements

The same two questions were run with six granted toolkit fixtures against the base commit and this branch. Each entry below estimates tokens as the JSON UTF-8 byte count divided by four, rounded up per component. The empty tool array counts as one estimated token. Actual provider tokenization and response framing differ.

| Checkout and turn | System | Workspace | Input and history | Declarations | Response schema | Total estimate | Tools declared |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Base, arithmetic | 248 | 0 | 12 | 856 | 0 | 1,116 | 14 |
| Branch, arithmetic | 93 | 261 | 12 | 1 | 63 | 430 | 0 |
| Base, connected apps | 248 | 0 | 43 | 856 | 0 | 1,147 | 14 |
| Branch, connected apps | 93 | 261 | 39 | 1 | 63 | 457 | 0 |

The separate cache-accounting fixture reported 100 input and 20 output tokens on each turn. On turn one the ledger recorded 40 cache-write tokens and zero cache reads. On turn two it recorded 40 cache-read tokens and zero cache writes. These counts are scripted to test the ledger. The reported production baseline of roughly 11,000 tokens and zero cache hits came from the issue. No production before/after measurement is available.

Stable system instructions, deterministic tool declarations and the scoped inventory precede dynamic history in the cacheable prefix. Changing the grants or declarations can invalidate it. A short prompt can fall below the provider's caching minimum even with a correctly placed breakpoint. [OpenRouter prompt caching](https://openrouter.ai/docs/guides/best-practices/prompt-caching)

## Verification scope

The two Gmail fixtures reproduce the reported envelope contract with required `data` and `successful` and an optional error. The fixtures are examples from the public contract, not snapshots of the affected customer's 63 rows. Other toolkit fixtures are synthetic. Live model routing, provider output drift, real cache hits, latency, and dollar savings remain unmeasured. [Composio Gmail tool catalog](https://docs.composio.dev/toolkits/gmail)

Changed implementation files are under `src/lib/runtime`: `output-schema.ts`, `validator.ts`, `effects.ts`, `dispatch.ts`, `executor.ts`, `automations/compiler.ts`, `alex/{agent,live,planner,provider-evidence,router,workspace}.ts` and `gateway/{types,openrouter}.ts`. The database change is `supabase/migrations/202612140001_runtime_v2_reliability.sql`. The catalog checker lives in `scripts/runtime-catalog-check.ts` and is registered in `package.json`.

Test changes are in `tests/runtime/{alex-golden.test,openrouter.test,output-schema.test,fakes,harness}.ts` and `tests/runtime/fixtures/tool-responses.json`.

## Commands and results

| Local command | Result |
| --- | --- |
| `npm.cmd run typecheck` | Exit 0. |
| `npm.cmd run build` | Exit 0. Next.js 16.4.6 compiled and generated 31/31 static pages. Telemetry was disabled and both Supabase URLs were set to loopback for this invocation. |
| `npm.cmd run test:runtime` | Exit 0. 127 passed, 0 failed, 0 skipped, 164.19 seconds. Includes the golden tests. |
| `npm.cmd run runtime:catalog-check -- tests/runtime/fixtures/tool-responses.json` | Exit 0. Six tools classified as envelope, zero anomalies. |
| `npm.cmd run runtime:catalog-check -- $catalogFile` | Expected exit 1 on a separate synthetic file. Reported all three tools and flagged the missing schema and dangling reference. |
| `git diff --check` | Exit 0. Git emitted Windows line-ending notices. |

The additional PostgreSQL 17 lab ran the following PowerShell commands against a fresh loopback cluster. It applied the repository migrations and ran `npm run test:runtime:rls`. All nine tests passed, including private chat isolation and concurrent worker controls. Exit 0.

```powershell
$lab = Join-Path $env:TEMP 'auvantra-pg17-rollout'
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/runtime-postgres-lab.ps1 -PgBin "$lab/pgsql/bin" -SchemaDirectory "$lab"
```
