# Sheets lead retrieval verification

Verified 2026-11-02 against spreadsheet `1_cPw-3sozC1NiTJFXXW2H7hUI4vBEmLdKbY--rPxmk4`, worksheet `outreach_leads_1355.csv`, sheet ID `2090711406`. This is a native worksheet, despite the tab's `.csv` suffix.

## Root causes found in saved job history and live execution

- `GOOGLESHEETS_VALUES_GET` uses a trailing read verb. The shared approval classifier recognized leading read verbs only, so it incorrectly classified this reader as a write and excluded it from automatic read preparation.
- Lexical ranking did not distinguish row content from resource metadata or downloads. Discovery could accept a nonempty, unsuitable search result without inspecting the actual toolkit's cell-value capabilities.
- Preparation generated aliases unsupported by selected schemas. Saved failures explicitly show unrecognized `range` and `sheet_name` inputs on earlier selections. A single bounded schema repair now preserves identifiers and uses the validator's corrective constraints before any dispatch.
- Successful retrieval could be discarded when presentation exceeded its 25-item schema cap. Nested traversal could add a parent item after reaching that cap. Presentation now applies a final hard cap independently of original receipt data.
- A successful Drive download receipt was treated as sufficient evidence to stop, and the model invented a parsing limitation. Spreadsheet completion now requires actual values evidence, and the existing autonomous decision loop can recover to an authorized values reader or the next bounded unread range.
- Gmail inbox-content requirements could incorrectly apply to Sheet-sourced outreach. The source remains Sheets for these objectives; Gmail is the downstream delivery app.

## Live read results

The opt-in verifier resolves the owner and employee from the existing job containing this exact spreadsheet ID, verifies live membership and employee permissions, and uses the existing workflow adapter's preparation, authorization and execution path. Its execution allowlist contains only the three read tools below. It does not claim or resume production jobs.

| Capability | Actual provider tool | Verified provider log |
| --- | --- | --- |
| Worksheet discovery | `GOOGLESHEETS_GET_SHEET_NAMES` | `log_t42Aryet1siC` |
| Grid metadata | `GOOGLESHEETS_GET_SPREADSHEET_INFO` | `log_8msmHH-qaF7V` |
| Header/sample A1:J4 | `GOOGLESHEETS_VALUES_GET` | `log_afv-7q7SQ12j` |
| Final range A1355:J1358 | `GOOGLESHEETS_VALUES_GET` | `log_iGbZ-tef1KjE` |

All tools used exact version `20261101_00`. A sample of four rows was followed by bounded batches of at most 25 rows. All 1,358 grid rows were covered. Provider-returned unquoted A1 tab names were accepted as equivalent to quoted request names after validation.

- 1,355 populated lead rows; 1,355 syntactically valid unique recipients.
- 1,355 subjects and 1,355 complete multiline bodies extracted without splitting on newline characters.
- Zero missing required fields, invalid addresses, duplicates, or opt-out/already-contacted statuses detected in these source rows. This does not prove deliverability or absence from an external suppression list.
- 58 successful durable read receipts, including discovery and metadata.
- Zero Gmail calls; zero emails sent; zero source edits.

Full bounded receipts, provider log IDs, JSON review records and an escaped HTML recipient-by-recipient preview are stored under ignored `.data/sheets-verification/` with private file permissions. These artifacts contain lead data and must not be committed. `report.json` includes provenance and a SHA-256 digest of the review artifact. `preview.html` shows exact subject/body text and exclusions for every populated row. The Jobs interface can derive the same preview from saved authorized row receipts, without asking Gemini to reproduce all message text.

## Delivery boundary and remaining blockers

The source suppression statuses are checked, but no external suppression list was supplied or verified. Sender identity, current Gmail capacity and applicable commercial-email requirements must be checked before delivery. The existing single-message approval is not batch approval. Campaign sends fail closed in both the autonomous and shared execution paths until a proper batch authorization mechanism exists; this change does not implement a bulk mail transport or silently convert per-message approval into batch authorization. Existing idempotency, uncertain-write handling and confirmed send receipts remain intact for supported individual messages.

The original production jobs were not restarted or altered. Their default 20-step budget cannot accommodate all 56 values reads at this conservative page size; the verifier uses its own bounded read-only scan. Production continuation must respect its saved budget and report remaining ranges rather than claim completion or inability to parse.

## Reproduce

```bash
node --conditions=react-server --env-file-if-exists=.env.local --import tsx \
  scripts/verify-sheet-leads-readonly.ts --live-reads --resume
```

`--resume` reuses recent matching authorized read receipts; it does not replay writes. Transient read rate limits have a finite delayed retry budget. Schema metadata is cached by tenant identity; credentials, account authorization and live records are not cached by this change.

## Campaign preparation follow-up

The recovered production read covered A1:L100. Preview assembly now projects verified wider ranges onto required columns A:J and canonicalizes quoted/unquoted tab names; it retains the original provider receipt. Campaign source prerequisites run before general model planning, so neither unsupported processing operations nor an array of Gmail arguments can replace the remaining reads. Subsequent reads are at most 100 rows, with a bounded 500 KB durable receipt budget and a separately compacted model context. Validation-rule and table-schema operations are excluded from values-reader selection.

Once every grid range is covered, the existing review checkpoint presents a hash-bound internal campaign preview confirmation. It never calls Gmail or authorizes delivery; edited source records invalidate the hash. Sender, suppression, capacity and delivery authorization requirements remain pending. The UI explicitly labels the action “Confirm preview only.”

Live continuation of job `5446bc44-cdab-46b5-ada0-2518e0234e52` recovered 99 populated records from its first 100 rows and successfully retrieved grid bounds. It then reached the employee's configured four-call task limit. That limit was not changed. Raising it requires owner authorization. Native batch reads can retrieve up to three bounded 100-row ranges per call, so the existing maximum limit of 10 is sufficient for this continuation. No stored employee limit or app permission was changed.
