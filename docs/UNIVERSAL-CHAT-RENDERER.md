# Universal chat results

`chat-tool-services.ts` executes actual Composio tools with the authenticated user's private account. `chat-tools.ts` passes the bounded provider result to `normalizeToolResult`, streams its validated receipt separately from Gemini text, and retains it in the existing versioned assistant-content envelope. No database migration is required. Plain-text historical messages and old preview-only receipts remain readable.

`tool-result.ts` selects layouts by semantic data shape, rather than maintaining a toolkit allowlist. Resource, message, task, metric and generic record layouts support current and future apps. Provider envelopes, email headers and rich-text document titles are normalized before rendering. Unknown records remain available as fields or tables. Resource URLs must be present in returned data; the renderer never constructs a resource link from a guessed ID.

`UniversalToolResult` renders compact cards, expandable lists, scrollable tables, action outcomes. Internal tool names, receipt IDs, execution timestamps and raw response previews are excluded from customer chat. `MarkdownMessage` uses react-markdown, GFM and rehype-sanitize; HTML and remote Markdown images are disabled, and links accept only absolute HTTP(S) URLs without credentials or control characters. Long URL labels use the hostname. Dark colors and purple accents follow `images reference/chat.png` and `chat2.png`.

## Approval boundary

Reads with recognized verbs proceed through the existing execution service. Writes, unfamiliar verbs and generic API/SQL/proxy actions require a review button showing the actual tool and exact parameters. The server signs a proposal bound to user, workspace, conversation, request, tool version, parameters and a ten-minute expiry. Approval is an authenticated same-origin POST; Gemini cannot supply an approval flag. The server rechecks conversation ownership, active agent, current tool version and account connection before execution. The existing execution claim prevents repeat delivery of the same action on retries. Uncertain outcomes are reported without automatic retry.

This intentionally conservative name-based policy can request approval for harmless unfamiliar tools. New mutating tools must never be added to the automatic-read patterns. The approval handler runs independently of Gemini and saves the resulting receipt into conversation history. Its button becomes usable after the initial response is saved. Existing per-user/workspace access rules remain in force; this change does not introduce a new agent-specific integration ACL system.

## Bounds and verification

Provider results retain the existing depth, field, record and payload limits. Cards show five records initially, with an option to reveal up to 25 normalized items. Normalized fields and descriptions have explicit Zod limits. Conversation storage is limited to 24,000 characters; saved views are reduced with an explanatory notice when needed. Approval proposals are retained rather than silently dropping their parameters. Very large combined proposals can exceed this existing storage limit and require a narrower request.

Run `npm test`, `npm run typecheck`, and `npm run build`. Run the independent renderer browser suite with `npx playwright test --config=playwright.renderer.config.ts`; it checks actual browser layout at 360, 768 and 1440 pixels without connecting to Supabase or external accounts. Fixtures exercise representative provider shapes and unknown toolkits. They do not certify every individual Composio action or live account configuration.
