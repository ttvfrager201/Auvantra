# Composio event delivery

This is a one-time setup for the AgentOS server/Composio project. Customers connect their apps and describe their jobs; they do not configure a webhook, select an API event, or enter JSON.

## Configure the server

1. Give AgentOS a publicly reachable HTTPS origin. A private Codespaces port returns GitHub authentication responses instead of delivering callbacks. In VS Code's **Ports** panel, change port **3000 → Port Visibility → Public**, or deploy AgentOS to a stable HTTPS domain. Keep AgentOS/Supabase sign-in enabled. Only the webhook callback itself is unauthenticated, with HMAC signature verification.
2. On the server hosting that origin, set `APP_URL` and the existing `COMPOSIO_API_KEY`, then run:

   ```sh
   npm run composio:webhook:setup
   # Or specify the public origin:
   npm run composio:webhook:setup -- --url https://your-agentos-domain.example
   ```

3. The command probes `/api/webhooks/composio` without authentication, creates the Composio V3 subscription for `composio.trigger.message`, and saves its signing secret to `.env.local` with mode 0600. It never prints the secret and refuses to replace an existing subscription pointing to another service.
4. Restart/redeploy the application and workflow worker with the updated environment. For managed hosting, load the same `COMPOSIO_WEBHOOK_SECRET` into that deployment's secret/environment manager. The callback's public GET endpoint should return `service: agentos-composio-webhook` and `configured: true`.

Do not use a private Codespaces URL, localhost, a URL requiring GitHub login, or an invented signing secret. The secret must be the one returned by the subscription in the same Composio project as the app's API key. Codespaces URLs are development endpoints; use a stable domain for production delivery.

Official Composio reference: https://docs.composio.dev/docs/setting-up-triggers/subscribing-to-events

## Customer experience

Choose **When something happens** and describe the business goal. AgentOS discovers actual event types for that employee's permitted connected accounts, ranks them against the objective, and asks Gemini to select an exact supported event. It then prepares and validates that event's configuration using the real Composio schema.

For the existing Gmail example, a live read-only planning check selected **New Gmail Message Received Trigger** (`GMAIL_NEW_GMAIL_MESSAGE`) and prepared its real `query` and `userId` configuration. No event slug was supplied by the customer. This planning check did not register a subscription, modify Gmail, or send mail.

Unsupported events produce a specific missing-capability explanation and a schedule alternative. Missing business context may require a question such as which channel to watch; users are never asked to choose API slugs or provide JSON. Server setup is checked before creating a job, so a missing webhook does not leave a falsely active listener. Jobs remain paused during registration and become watching only after the provider registration is confirmed. A failed listener cannot accidentally retry as a historical one-off job.

## Autopilot authorization

The updated panel presents connected-app cards, readable action toggles, allowed destinations, and a high-risk review boundary. Explicit email addresses in the user's own request are suggested as destinations for review; they do not grant permission by themselves. Account IDs and tool slugs remain in the exact-permissions disclosure.

**Authorize & Start** is the explicit consent action: the API still requires confirmation, permitted account/tool/recipient scopes, existing employee permissions, and all normal approval restrictions. Review mode retains its ordinary Start button. No global permissions, OAuth scopes, or high-risk exemptions are granted by this UI change.

## Verification

- Unit/integration suite: 183 passed; the 9 disposable PostgreSQL tests also passed in their separate local run.
- Targeted event-selection, configuration, setup-security and Start checks: 9 passed.
- Browser tests: 6 passed at 360/844/1440 pixels, covering existing Review and redesigned Autopilot/event flows.
- TypeScript and production build passed.
- The setup command correctly refused a private Codespaces URL without creating a subscription or writing a signing secret. The current port was subsequently made public and the signing secret matches the registered Composio V3 subscription. The canonical callback now serves `/api/webhooks/composio`; the original `/api/workflows/webhook` route remains compatible.
