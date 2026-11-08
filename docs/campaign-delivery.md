# Campaign delivery: implementation and verification

**Deployment status:** campaign sending is currently disabled by `src/lib/mail-capability-policy.ts`. The production API rejects setup/check/approval/resume; the campaign queue does not dispatch; the Gmail adapter independently refuses sends. The visible UI shows the product-policy notice. This conflicts with the requested enabled delivery path and requires a product-policy decision before activation. Do not remove those guards as part of a sender setup or a test. No real campaign emails were sent.

## Reused architecture and original gap

The existing Google Sheets reader, complete searchable 1,355-message source preview, autonomous job engine, source preview confirmation and per-action campaign guards remain. Preview confirmation never authorized delivery. The previous UI displayed hardcoded readiness requirements; there was no connected campaign dispatch provider. The new implementation reuses the existing Supabase service client, organization/owner identity, private Composio connections, account/employee permissions, tool schema validator, subscription tool-call metering and persistent workflow-worker process. Gemini routing and legacy workflows are unchanged.

## Delivery implementation (currently dormant under product policy)

- `202611060001_campaign_delivery.sql`: tenant-isolated Supabase campaigns, exact recipients, approvals, suppressions, contact reservations and shared sender pacing. State is not held in a developer terminal or local SQLite. Only the existing worker's health and legacy infrastructure use their existing local storage.
- `/api/campaigns`: authenticated owner-only commands reconstruct the source snapshot server-side; clients cannot substitute recipient records. Setup saves business details, sending identity, explicit audience permission, complete imported suppression/prior-contact lists and a conservative daily cap. Missing migration/configuration is an actionable error.
- `/unsubscribe/[token]`: encrypted, authenticated workspace/address tokens, confirmation GET and opt-out POST. No login or expiry is imposed on recipients. Opt-outs persist across the workspace, exclude queued recipients and revoke active campaign approval. Already dispatched mail cannot be recalled. Key rotation supports retained previous secrets.
- SHA-256 batch manifest binds original source, account, sender, exact messages including generated business/opt-out footers, exclusion decisions, schedule and versioned provider schemas. Separate approval records persist actor, manifest and timestamp. Editing invalidates approval. The fingerprint is checked transactionally again before each dispatch. Readiness refreshes do not change the immutable manifest; newer opt-outs revoke approval.
- `campaign-delivery.tsx`: guided setup, actual check states, paginated searchable final recipient messages, exclusions/reasons, exact edit, separate explicit approval, schedule limitations, progress counts and pause/resume/cancel. This component is implemented but is not currently mounted; the policy notice is mounted instead.
- Existing persistent worker: bounded campaign claims use Postgres leases and token fencing; shared sender slots and recipient contact reservations prevent concurrent duplicates. Parent-job pause/cancel is enforced by a database trigger.
- Gmail adapter discovers actual account-scoped profile/search/content/send capabilities, fetches versioned input schemas, validates arguments and disables transport retries. Unsupported schema/response shapes block delivery. Unknown dedicated providers stay unsupported; the adapter contract allows additional verified providers without claiming catalogue presence means bulk sending support.
- Sends first reserve a recipient durably. Provider message identity is committed before a separate Sent verification read. Verification requires matching identity, Sent label, recipient, subject and exact plain-text body. Verification reads may retry; sends with missing/unknown outcomes never automatically retry. Expired dispatched leases become uncertain. Late receipts survive cancellation.

## What readiness actually verifies

1. Recipient syntax, complete subject/body, header safety, source exclusions and duplicates.
2. Comparison with explicitly confirmed customer-imported do-not-contact and previous-contact lists, workspace opt-outs and saved contact reservations. This does **not** prove an external imported list is complete.
3. Connected sender identity, active owner/employee/account permissions and actual discovered capabilities. Granted OAuth read/send scopes must be present in the actual connected-account state; unknown scopes block readiness. Only their fingerprint is persisted, never token values. Customer permission attestation is saved. A successful profile read alone is **not** proof Gmail will accept a send; expired/missing provider permissions stop delivery.
4. Business disclosure, postal address, explicit audience/permission attestation and managed unsubscribe link in every final message. This is a technical/attestation check, not an independent legal or postal-address certification.
5. Recent Gmail Sent history is paginated using actual returned messages, never `resultSizeEstimate`. Metadata-only messages consume the full conservative allowance rather than being interpreted as available capacity. Complete prior Gmail contact history is searched per recipient immediately before sending; already-contacted recipients are skipped even if included in the approved preview.
6. Conservative platform capacity is at most 100 recipients per rolling day (default 50), at least 60 seconds apart; UI default is 120 seconds. Observed sent activity and durable platform reservations share the allowance. Gmail does not expose a dependable remaining-message-quota endpoint. The UI explicitly describes this as a conservative allowance, **not verified remaining Gmail quota**. Provider sending-limit rejections defer delivery; lower actual Gmail restrictions always apply. No account rotation.

An initially exhausted allowance blocks approval. Once approved, exhausted capacity defers subsequent dispatch and is checked again. A provider-reported quota rejection is retried only when explicit non-acceptance is known, with bounded attempts/backoff. Generic proxy failures and transport timeouts are uncertain and are not retried as sends.

## Deployment and controlled live-test prerequisites

1. Resolve the disabled bulk-sending product policy before mounting/enabling the new delivery path. The existing 1,355 real recipients must remain unsent.
2. Apply the new migration to the intended Supabase deployment. It has only been applied to disposable local Postgres during development.
3. Set a reachable public HTTPS `APP_URL` and a strong `CAMPAIGN_UNSUBSCRIBE_SECRET` of at least 32 characters on web and worker. Keep old keys in `CAMPAIGN_UNSUBSCRIBE_PREVIOUS_SECRETS` when rotating; retain them while old messages may be used to unsubscribe.
4. Run the existing worker on a persistent host; deploy web and worker code together. Verify its campaign queue health and Supabase service connectivity.
5. Verify actual Composio Gmail schema/response compatibility using an explicitly designated test account, actual OAuth permissions and read-only history/profile calls. Provider mocks are not this verification.
6. Supply current authoritative suppression/contact lists and business/audience attestations. Dedicated-provider delivery needs its own capability-verified adapter; no dedicated bulk provider is currently enabled.
7. Use a tiny batch addressed only to consenting test recipients. Review its exact final messages and separately approve that batch. Actual sends require separate explicit authorization; implementation/testing never authorizes the real 1,355-recipient campaign.

## Test scope

`npm run test:jobs:postgres` creates disposable Postgres/PostgREST, applies real migrations and exercises the existing job engine plus campaign RPC/worker tests using injected simulated providers. It covers the full 1,355-recipient manifest/pagination (only a synthetic sample is dispatched), no send before approval, wrong hashes, suppression/contact exclusions, exhausted capacity, failed reads, edits/opt-out invalidation, concurrent workers, safe expired reservations, uncertain dispatched leases, receipt-only restart recovery, quota backoff, pause/resume, cancellation during acceptance and accurate outcome counts.

`tests/campaign-provider.test.ts` exercises the real Gmail adapter against an in-process Composio fixture. The fixture enables the adapter **only inside that test bundle**; production policy stays disabled. Tests cover exact schema arguments, unsupported constraints, disabled transport retries, explicit quota versus unknown errors, history pagination and independently verified message receipts. Token/source validation has separate unit tests. No test sends real mail or contacts Composio.

These checks establish simulated state-machine and SQL behavior, not real-provider deliverability, exact Gmail quota availability, legal compliance or successful live campaign delivery.

Primary references: [Gmail provider errors and sending limits](https://developers.google.com/workspace/gmail/api/guides/handle-errors), [Workspace rolling sending limits](https://support.google.com/a/answer/166852), [personal Gmail limits](https://support.google.com/mail/answer/22839), [FTC commercial-email guidance](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business).
