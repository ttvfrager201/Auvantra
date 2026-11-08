# Email capability policy

| Capability | Current policy |
| --- | --- |
| Read and summarize email | Allowed within existing connected-account permissions |
| Draft personalized email | Allowed within existing write permissions |
| Reply to an existing customer | Allowed through existing approval and authorization controls |
| Send an individual email | Explicit approval required |
| Automatically respond to customers | Requires the existing explicit employee/account/tool/recipient authorization scope |
| Bulk cold outreach, including 100+ or 1,355 recipients | Blocked for now |

Bulk sending is a product restriction. Sender setup, provider capacity, a preview confirmation, or an old campaign approval cannot override it. Prepared campaign messages remain available for review and copying.

Enforcement exists in chat execution, autonomous job sending, workflow authorization, campaign setup/check/approval/resume requests, the campaign worker queue, and the real Gmail campaign send adapter. Send guards check the original objective and actual recipient-envelope size. Existing spreadsheet campaign guards remain in place. Drafting and reading do not enter the send guard. The policy does not try to infer every paraphrase of cold outreach or detect a campaign deliberately split across unrelated individual requests.

The campaign delivery implementation is dormant. Its presence does not imply permission to send campaigns. Do not enable the campaign worker or remove adapter guards as part of sender setup. No real emails are sent by policy tests.
