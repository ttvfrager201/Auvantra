# Workflow reliability verification — 2026-10-29

This pass fixes execution contracts and verifies the Gmail path against a real connected account. It does **not** complete the requested product rebuild.

## Findings

- The current workflow engine uses SQLite (`WorkflowStore`), not Supabase workflow persistence. Supabase verifies workspace membership and employees. Existing workflow documentation describing missing worker credentials is stale for this environment: credentials are now configured and live identity verification succeeded.
- No independently supervised workflow worker was observed running. Browser-independent operation is implemented by the existing worker, but requires deployment and supervision on a persistent shared volume.
- Business sentences can fail catalog metadata searches. Existing discovery already has a bounded app-catalog fallback; that behavior was retained and its regression tests pass.
- Planning checked connected app names and Gemini's coverage verdict, but did not provide actual tool capabilities to that verdict. The review now receives discovered capabilities and rejects apps with no available actions.
- Generated arguments were parsed as JSON without validating the actual provider input schema. Preparation and reauthorization now validate it; Chat uses the same validator.
- Provider success checks did not reject explicit nested failures. The shared contract now requires a positive provider confirmation and rejects nested failure/error envelopes while allowing successful empty searches.
- Agent completion previously checked the cursor rather than confirmed receipts. A successful step count could not establish that email contents were fetched. Observations now include their exact prepared action, and evidence validation distinguishes IDs/snippets from actual contents. Content-dependent Gmail completion and outgoing actions are blocked while discovered messages lack content. Outgoing content-dependent actions also require at least one retrieved message.
- Generic provider failures discarded distinctions useful to recovery. User messages now distinguish provider-reported authentication, permission and rate-limit errors; unknown failures remain unknown. Classification examines error/status fields rather than email contents.

## Changes

- `src/lib/workflows/tool-contract.ts`: shared argument validation, positive success checks and cause-supported failure explanations.
- `src/lib/workflows/evidence.ts`: source evidence and Gmail content tracking.
- `src/lib/workflows/engine.ts`: receipt-based completion and Gmail source-content checks, including sequential content-dependent jobs.
- `src/lib/workflows/store.ts`: include action provenance alongside persisted observations.
- `src/lib/workflows/services.ts`: capability-aware plan review, schema validation at preparation/authorization, result validation and evidence context for Gemini.
- `src/lib/chat-tool-services.ts`: reuse shared input/result contracts.
- `scripts/test-workflows-gmail.ts`, `package.json`: repeatable live read-only verification and optional reply preparation that stops at approval. The script uses an isolated persistent queue, verifies the actual Supabase owner, employee and scoped Composio account, and independently refuses every external write dispatch.
- `tests/workflow-evidence.test.ts`, `tests/workflows.test.ts`, `tests/workflow-services.test.ts`: source-content, empty-search, schema, provider-failure, approval and simulated outgoing regressions; updated catalog fixture.

Gemini routing, shared project quotas, existing connections and backend approval policies are retained. No new AI provider or paid hosting dependency was added.

## Live evidence

Executed the production engine and Composio adapter against the authorized Gmail connection, using the specified sender and exam-grade query. Message bodies and credentials are deliberately omitted here.

1. Read-only run `a8df8ea1-0b3b-41d1-9c08-d1bebed75f85` completed. One matching message was discovered and its contents retrieved. Both provider receipts confirmed success, with no truncation:
   - Search: `log_NIpsz08EWx1y`.
   - Full message: `log_DD3Ph2rjhKm4`.
   - Persisted locally in `.data/gmail-verification-1e3d0e52-9b6f-426c-b5de-2e21a03cca21.sqlite`.
2. Reply-preparation run `3e999423-0592-4643-9992-930aff882aa4` performed two confirmed reads, retrieved one message, prepared an exact outgoing reply and reached `waiting_approval`. Its isolated workflow was paused afterward. No approval was granted and no outgoing action was dispatched.
   - Persisted locally in `.data/gmail-verification-08dc579d-6ca6-47c6-b246-d3d69c0f6387.sqlite`.
3. The interrupted earlier reply-preparation attempt resides in its own isolated verification database; it cannot be consumed by the application worker.

These are isolated verification runs, not entries in the main dashboard queue. The first proves real retrieval and analysis completion. The second proves real retrieval and a persisted proposed-reply approval checkpoint. Neither proves a live send.

Repeat with:

```sh
npm run test:workflows:gmail
npm run test:workflows:gmail -- --prepare-reply
```

The script requires server credentials already configured locally. If multiple workspace owners have Gmail, set `WORKFLOW_TEST_USER_ID` to select one; it refuses ambiguous selection. It never prints message bodies, account tokens or API keys.

## Validation and limits

The full automated suite passed 156 tests, including the final simulated-send regression. The focused workflow suite also passed 51 tests. It exercises search, content retrieval, exact proposed reply, persisted manual approval, approval consumption, a clearly labelled fixture send and completion. Fixture sends are not external evidence. Type checking passed after the final simulated-send regression was added. The production build, formatting check and git diff whitespace check passed.

Remaining work includes Supabase-native workflow state/queue/approval persistence, supervised worker deployment, the broader default UI redesign, and comprehensive browser and real scheduling/event tests. Existing conversational refinement, approvals, bounded agent execution and scheduling were present before this pass; they were not newly built here. Grade ambiguity handling and general semantic completeness still depend on Gemini and human review. The content guard conservatively inspects provider response shapes; it is not proof that all requested business outcomes have been satisfied. No live send, payroll, finance or administration test was performed. An approved live send remains unverified.
