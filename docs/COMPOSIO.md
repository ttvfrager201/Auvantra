# Composio setup

The app uses the official [`@composio/core` TypeScript SDK](https://docs.composio.dev/reference/sdk-reference/typescript). Version 0.27 requires Node.js 22.22.3 or newer; Node.js 24 LTS is recommended.

1. Create a Composio project and copy its API key from [project settings](https://dashboard.composio.dev).
2. Set `COMPOSIO_API_KEY` in `.env.local` and your deployment's server environment. Keep it server-only.
3. Run `npm run composio:check`. This reads the Gmail toolkit to verify authentication; it does not connect an account or execute an action.
4. Restart the app after changing environment variables.

## Using the client

Import `getComposio` and `composioUserId` from `@/lib/composio` in server code. Get the current viewer through `requireViewer()` and derive the Composio user ID with `composioUserId(viewer)`. This scopes connections to both the workspace and the signed-in user. Never accept that identity directly from a browser request.

The client initializes only when called, so the app can still start without a Composio key. SDK tracking and version checks are disabled.

## Integrations page

Open **Integrations** in the dashboard sidebar (or `/dashboard/integrations`). The marketplace loads every page of the Composio toolkit catalog, caches public app metadata for five minutes, and shows the actual available count. Search, category filters, per-app tool counts, and incremental rendering keep the full catalog usable.

Connection status is loaded separately for the signed-in user's workspace-scoped Composio identity. **Connect** creates a session restricted to the selected toolkit and opens Composio's hosted authorization flow. Its callback returns to `/dashboard/integrations`, where status is fetched again from Composio. A success banner and card highlight appear only after the returned account ID matches an active connection in that user's scoped account list. Callback parameters are then removed so refreshing does not replay the animation. The catalog scrolls inside the viewport while the search and filters stay visible; animations respect reduced-motion preferences. Apps that need no authentication are labeled accordingly. Some apps require authentication configuration in your Composio project or a paid account with the app provider.

`GET /api/integrations` requires a signed-in workspace member. `POST /api/integrations` also checks the request origin, rate limits connection requests, validates the toolkit against the catalog, and derives the Composio user identity on the server. Neither endpoint returns credentials or connected-account details.

## Chat app discovery

Gemini chat uses the configured Composio client to discover active app connections and tool metadata, search the catalog for workflow recommendations, and display connection cards. The Apps button and recommendation cards open a dialog in chat. Authorization uses a popup returning to `/integrations/complete`; the main window polls authenticated status and updates connection cards without navigating away. Status-only polling uses `GET /api/integrations?statusOnly=1&connectionId=…` and returns no credentials or account details.

`POST /api/integrations` accepts `source: "chat"` to select this callback; the marketplace keeps its existing `/dashboard/integrations` return path. The connection ID is returned for scoped status verification. Chat also executes real app tools after discovery and schema lookup. Every execution resolves the current user's active private connection on the server, pins a concrete tool version, and returns genuine results and an action receipt. Retry claims and bounded results use the existing persistent data directory. The Gmail/Calendar task simulator remains separate. See [Gemini chat](GEMINI-CHAT.md) for the function loop and persistence details.

### Connected accounts and approval preferences

Integrations shows connected accounts, available apps, and AI employee counts. Use the Connected apps, Discover apps, and Permissions views to find an app or open its Manage dialog. The dialog shows the connected account and permission choices for each employee; selections take effect when you choose Save permissions. Integrations lists your active private accounts and lets you disconnect each account. Disconnecting removes the connection in Composio and clears its saved approval preferences.

Choose a default approval mode for each account, or override it for a particular AI employee:

- **Read only**: allow read operations and prevent changes, including previously pending approvals.
- **Ask before changes** (default): read operations run directly; operations that change data and unfamiliar operations require review.
- **Allow approved actions automatically**: run requested actions without further approval prompts for that account and employee scope.
- **No access**: prevent both reads and changes through that account.

Chat review cards offer **Approve once** for the exact action, or **Approve & always allow this integration** for that connected account and the current AI employee. Signed approvals expire after ten minutes and bind the user, workspace, connected account, conversation, request, exact tool version, and parameters. Existing approval cards generated before account binding must be requested again.

Preferences are enforced on the server and stored in the SQLite database under `AGENTOS_DATA_DIR`, alongside execution deduplication records. Keep this directory on persistent storage. Accounts and preferences are private to each signed-in user within a workspace. If multiple accounts are connected for an integration, disconnect the unwanted accounts before executing actions; the agent does not choose credentials arbitrarily.
