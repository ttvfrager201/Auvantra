# Mastra migration status

> Phase 3 requires a deployment-admin-owned workspace allowlist in addition to
> the disabled-by-default kill switch. See `../MASTRA-PHASE-3-SUMMARY.txt` for
> exact configuration, verification evidence and rollback instructions. Earlier
> phase descriptions below are historical, not current rollout instructions.

> Phase 2 supersedes the tool-only implementation described below. The flagged
> path now invokes a real Mastra Agent with the managed Gemini model adapter and
> dynamically authorized workspace tools. See `../MASTRA-PHASE-2-SUMMARY.txt`
> for changed files, local verification and remaining rollout limitations.

## Architecture audit

| Concern                             | Existing implementation                                                                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Supervisor and employee chat prompt | `src/app/api/chat/route.ts` builds employee instructions; `src/lib/chat-generation.ts` runs the shared bounded reasoning/tool loop                      |
| Text-only legacy agent              | `src/lib/agent-chat.ts`, explicitly cannot execute actions                                                                                              |
| Employee creation                   | `src/lib/internal-employees.ts`, `src/lib/supabase/agents.ts`                                                                                           |
| Gemini routing and quota            | `src/lib/gemini.ts`, `src/lib/gemini/runtime.ts`, `router.ts`, `scheduler.ts`; preserve these rather than introducing an unmetered model client         |
| Composio                            | `src/lib/composio.ts` binds organization and user; `chat-tool-services.ts` authorizes discovery and execution; `chat-tools.ts` validates and dispatches |
| Durable execution                   | `src/lib/workflows/engine.ts` and `store.ts`; `src/lib/jobs/engine.ts` and `store.ts`; existing Railway worker owns scheduling                          |
| Budgets                             | Chat has six execution rounds, six preparation rounds and twelve execution calls; jobs track approved step/tool/runtime limits                          |
| Chat persistence and context        | Chat route, `chat-history.ts`, `chat-continuation-store.ts`; bounded history includes source observations                                               |
| Checkpoints                         | `ChatGenerationState` includes tool snapshots, counters and contents; continuation worker reauthorizes membership, employee and conversation            |
| Approvals and external effects      | `tool-approval.ts`, `intent-policy.ts`, `app-executions.ts`; claims and receipts prevent blind replay of uncertain writes                               |
| Background work                     | `scripts/workflow-worker.ts` handles workflows, jobs, campaigns and chat continuations                                                                  |

## Findings and limits

Static inspection establishes possible failure paths, not the cause of a specific reported production incident. No production execution was examined.

- Discovery and retrieval consume bounded rounds; long retrieval chains can exhaust the six-round execution allowance.
- `executeOnce` records interrupted reads as unknown outcomes as well as writes. Retrying an identical claimed read cannot recover automatically. A future change should distinguish replay-safe reads while retaining write tombstones.
- Text-only `chatWithAgent` cannot execute actions; its existence alone does not establish that the live supervisor uses it. The main chat route uses `generateToolChat`.
- Context is bounded to 24 messages and a character budget. Omitted observations cannot support claims about complete historical coverage.
- Existing tests described substantial safeguards already in place. The user subsequently requested removal of test scripts and no test execution; those scripts, fixtures, SQL tests and CI test commands were removed.

## Incremental implementation

Installed exact open-source `@mastra/core` 1.83.0 (Node >=22.13; repository uses Node 24). The first bridge uses Mastra `createTool` to invoke the existing request-scoped authorized dispatcher. It is selected only when `MASTRA_AGENT_ENGINE_ENABLED=true`; default behavior remains the original engine. Gemini generation, quota, approvals, receipts, UI events and checkpoint ownership stay in the existing path. No additional provider client, cloud service, scheduler or persistent memory store was introduced.

This is a tool primitive integration, **not a completed Mastra agent/workflow migration**. Its generic envelope validation supplements existing provider-specific input validation; it does not add full provider output schemas. No end-to-end task success is claimed.

## Remaining migration gates by phase

1. Audit above; production failures still need scoped receipts and traces.
2. Core package and disabled tool bridge implemented; full managed Gemini model adapter remains.
3. Existing supervisor retained; Mastra agent reasoning remains pending.
4. Dispatcher bridge implemented; live Composio verification remains pending.
5. Existing durable engine retained; Mastra workflow integration and read recovery remain pending.
6. Existing scoped context retained; no new summarization or retention mechanism added.
7. Existing structured diagnostics retained; error taxonomy expansion remains pending.
8. Existing tool activity/approval UI retained; no UI changes made.
9. Automated test scripts removed at user request; no tests run or new test scripts added.
10. Feature flag defaults off. No deployment or global enablement performed.

Next gate is an explicitly scoped development Gmail read through the bridge with an authenticated workspace/user, confirmed message-content evidence and a verified summary. Do not migrate all agents or enable globally before that gate. Build/typecheck results are not evidence of task completion. Roll back the bridge by removing the flag or setting it to false on both backend and worker.
