# Gmail job recovery verification

Job: `06afba9a-0ef3-4469-9f99-1832e6c3e25d`.

Root cause: the planner treated webhook body content as sufficient to propose a reply, while the runtime correctly required a successful saved retrieval on the exact connected account. The worker treated the guard rejection as a generic failure, cleared the plan and asked Gemini again without performing the prerequisite read. The saved failed run had nine model requests, no tool calls and repeated reply plans.

The worker now retrieves event sources before planning; converts missing reply evidence into a bounded read; validates the actual Composio schema; saves raw receipts and decoded content; binds sender, recipient, message, thread and account; rejects ambiguous or invented grades; and caps repeated failures. An 80% score meets the threshold. Trigger previews remain observations rather than content evidence. Thread-only events can identify a unique matching sender and subject; ambiguous threads stop for review. Review jobs always pause before writes.

Gmail setup now uses the discovered new-message schema and specified sender directly. It does not need a grade keyword, subject pattern or template. Workflow and chat instructions also distinguish genuinely missing content from optional formatting choices.

The Advanced budgets and legacy workflows containers are removed. Delete hides terminal attempts using existing JSON job state, preserving receipts and deduplication records. Scoped compare-and-set updates protect concurrent state. The temporary storage failure was caused by a filter referring to an unapplied column; that dependency was removed and the live snapshot subsequently loaded successfully. No migration is needed. Supabase CLI confirmed all existing migrations are synchronized.

## Real receipts and final status

- Full source read: `GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID`, version `20261029_00`, log `log_-E2ubVmKOSOY`, account `ca_7EA2yugk_AMp`.
- Exact source message and thread: `1a18de0fac1b4867`, body `It is 95%`.
- Saved Review checkpoint initially had zero outgoing actions.
- The user approved through the application. The first attempt encountered the verification-only zero action allowance. The normal allowance was restored, approval was reset, and the user approved again at `2026-10-30T20:20:45.925642Z`.
- Gmail confirmed the approved reply: log `log_Mrr6N1ZoLOY4`, sent message `1a18e78e27b86ddb`, same source thread. Final job status: `completed`, one outgoing action, no error.
- Sent body: `Congratulations on your 95% grade! That is an excellent achievement.` The provider reply path appended quoted original email history; that quote was absent from the prepared body. The discovered reply schema exposes no quote-disable option.
- Earlier 85% emails are distinct messages: `1a18dbd2b817114a` and `1a18db60ff069eb5`. Individual full-read logs: `log_WsJay3iBluKt`, `log_ON02d6D6Ivcp`. Search log: `log_8tD7DRzCkI_R`.
- A signed replay of the existing provider event returned HTTP 200 and `duplicate: true`; it left exactly one execution for the event.

## Changed files for this repair

- `src/lib/jobs/gmail-source.ts`: source observation, normalized content, prerequisites, grade and reply validation.
- `src/lib/jobs/engine.ts`: deterministic retrieval, failure recovery, Review enforcement and verified progress.
- `src/lib/jobs/scheduler.ts`: account-attributed event context bound to child execution.
- `src/lib/jobs/event-plan.ts`: schema-validated sender filtering without unnecessary grade-format questions.
- `src/lib/jobs/store.ts`, `src/lib/jobs/schema.ts`: deletion state and scoped list/archive behavior.
- `src/app/api/jobs/route.ts`: delete command.
- `src/components/jobs.tsx`: remove advanced containers and expose deletion.
- `src/app/api/chat/route.ts`, `src/lib/workflows/services.ts`: inspect source before requesting grade-format clarification.
- `scripts/workflow-worker.ts`: include source recovery module in runtime fingerprint.
- `scripts/verify-gmail-job-recovery.ts`: selected-job real-read verification; prohibits outgoing execution.
- `tests/job-gmail-source.test.ts`, `tests/job-event-plan.test.ts`, `tests/jobs-postgres.test.ts`, `tests/renderer/jobs.spec.ts`: recovery, source/account isolation, threshold, timeout, duplicates, Review, deletion and setup regressions.

Existing unrelated workspace modifications were retained.

## Checks completed

The full suite passed with 191 passes and 14 skipped database tests; all 14 database integration tests passed separately. Eight source-validation tests passed, and the final five event-planning tests passed. All six UI tests passed, including deletion and removed advanced controls at three viewport widths. TypeScript checks passed. Production builds passed before the final setup-prompt and deterministic Gmail configuration changes; those final changes passed targeted tests and TypeScript checks. Further checks were stopped at the user's request.

The controlled database tests use provider fixtures. The original source retrieval and later user-approved reply above used real Gmail. The live read verification itself sent no mail; the later application approval did.
