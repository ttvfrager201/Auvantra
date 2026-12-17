import { ShortCache } from "../cache";
import { span } from "../timing";
import { LimitsSchema } from "../plan";
import { connectedIntegrations } from "../../integrations";
import { getComposio } from "../../composio";
import { permissionMode } from "../../integration-permissions";
import { db as permissions } from "../../db";
import { assertApplicationAccess } from "../../application-entitlements";
import { assertEmployeeAccess, workspaceEntitlement } from "../../billing";
import { workerDatabase } from "../../workflows/services";
import { dispatchIntegrationAction } from "../../integration-execution";
import {
  getHandlerForTool,
  resolveAndBindAccountIdentifiers,
} from "../../account-identifier-resolver";
import {
  requiresMailConfirmation,
  requiresSensitiveConfirmation,
} from "../../tool-risk";
import {
  assertSheetReadScope,
  isSheetValueReader,
} from "../../retrieval-capabilities";
import { bulkMailSend } from "../../mail-capability-policy";
import { leadCampaignObjective } from "../../lead-preview";
import { gmailReplyEvidence } from "../../workflows/evidence";
import { openRouterTransport } from "../gateway/openrouter";
import { classification, type Authority, loadCatalog } from "../validator";
import type { Db } from "../db";
import { hash, ToolError, type Json } from "../effects";
import { lockLease, type Lease } from "../store";
import { currentApproval, actionHash, type Services } from "../dispatch";
import type { Viewer } from "../../types";
import { flag } from "./turns";
import { outputContract } from "../output-schema";
import {
  providerEvidence,
  reserveBeforeMessagingDispatch,
} from "./provider-evidence";

async function* uncachedCatalogPages(
  config: string,
  toolkit: string,
  query?: string,
  version?: string,
) {
  const client = getComposio().getClient().withOptions({ maxRetries: 0 });
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await client.tools.list(
      {
        auth_config_ids: [config],
        toolkit_slug: toolkit,
        limit: 250,
        query,
        cursor,
        ...(version ? { toolkit_versions: { [toolkit]: version } } : {}),
      },
      { signal: AbortSignal.timeout(20000) },
    );
    yield page.items.filter(
      (t) =>
        t.toolkit.slug === toolkit &&
        t.version &&
        t.version !== "latest" &&
        t.input_parameters?.type === "object",
    );
    cursor = page.next_cursor ?? undefined;
    if (cursor && seen.has(cursor)) throw new Error("Catalog cursor repeated");
    if (cursor) seen.add(cursor);
  } while (cursor);
}
let billingClient: ReturnType<typeof workerDatabase> | undefined;
type CatalogPage = AsyncGeneratorValue<ReturnType<typeof uncachedCatalogPages>>;
type AsyncGeneratorValue<T> = T extends AsyncGenerator<infer V> ? V : never;
const toolIndex = new ShortCache<CatalogPage[]>(30000, 128);
type Accounts = Awaited<ReturnType<typeof connectedIntegrations>>["accounts"];
const inventories = new ShortCache<Accounts>(30000, 128);
const memberships = new ShortCache<void>(5000, 128);
type Catalog = Awaited<ReturnType<typeof loadCatalog>>;
type IndexedTool = {
  tool: Catalog[number];
  input: string;
  output: string;
  effect: ReturnType<typeof classification>;
};
const catalogs = new ShortCache<Catalog>(30000, 64);
const routingIndexes = new ShortCache<
  Pick<Catalog[number], "toolkit" | "tool" | "description">[]
>(30000, 128);
const indexes = new WeakMap<Catalog, Map<string, IndexedTool>>();
function indexCatalog(catalog: Catalog) {
  let index = indexes.get(catalog);
  if (!index) {
    index = new Map(
      catalog.map((tool) => [
        toolKey(tool),
        {
          tool,
          input: hash(tool.schema),
          output: hash(tool.output_schema),
          effect: classification(tool),
        },
      ]),
    );
    indexes.set(catalog, index);
  }
  return index;
}
const toolKey = (t: { toolkit: string; tool: string; version: string }) =>
  JSON.stringify([t.toolkit, t.tool, t.version]);
async function* catalogPages(
  config: string,
  toolkit: string,
  query?: string,
  version?: string,
  tenant?: string,
) {
  // Targeted dispatch validation always bypasses the metadata cache.
  if (query || !tenant) {
    yield* uncachedCatalogPages(config, toolkit, query, version);
    return;
  }
  const key = JSON.stringify([tenant, config, toolkit]);
  const pages = await toolIndex.get(key, async () => {
    const rows: CatalogPage[] = [];
    for await (const page of uncachedCatalogPages(config, toolkit))
      rows.push(page);
    return rows;
  });
  yield* pages;
}
export interface LivePorts {
  verifyAccess?(): Promise<void>;
  accounts?(): Promise<Accounts>;
  applicationAccess?(toolkit: string): Promise<void>;
  permission?(account: string): ReturnType<typeof permissionMode>;
  gateway?: Services["gateway"];
}
export async function liveServices(
  db: Db,
  l: Lease,
  automation = false,
  shadow = false,
  ports: LivePorts = {},
): Promise<Services> {
  const [r] = await db.query<{
    user_id: string;
    agent_id: string;
    conversation_id: string;
    key: string;
    objective: string;
  }>(
    "select user_id,agent_id,conversation_id,objective,coalesce(migration_key,request_key) key from public.rt_runs where org_id=$1 and id=$2 and user_id=public.rt_subject($1)",
    [l.org_id, l.id],
  );
  if (!r) throw new Error("Turn unavailable");
  const billing = ports.verifyAccess
      ? undefined
      : (billingClient ??= workerDatabase()),
    config = automation
      ? await import("../automations/compiler").then(async (m) => {
          const limits = await m.settings(db, l.org_id, true);
          return limits ? { limits } : null;
        })
      : shadow
        ? {
            limits: LimitsSchema.parse(
              (
                await db.query(
                  "select limits from public.rt_chat_flags where org_id=$1",
                  [l.org_id],
                )
              )[0]?.limits,
            ),
          }
        : await flag(db, l.org_id);
  if (!config) throw new Error("Runtime disabled");
  const viewer: Viewer = {
    id: r.user_id,
    orgId: l.org_id,
    name: "",
    email: "",
    role: "member",
  };
  const mode = (account: string) =>
    ports.permission
      ? ports.permission(account)
      : permissionMode(permissions(), viewer, account, r.agent_id);
  async function checkMember() {
    if (ports.verifyAccess) return ports.verifyAccess();
    const [m, a] = await Promise.all([
      billing!
        .from("organization_members")
        .select("user_id")
        .eq("organization_id", l.org_id)
        .eq("user_id", viewer.id)
        .maybeSingle(),
      billing!
        .from("agents")
        .select("id")
        .eq("organization_id", l.org_id)
        .eq("id", r.agent_id)
        .eq("status", "active")
        .is("deleted_at", null)
        .maybeSingle(),
    ]);
    if (m.error || !m.data || a.error || !a.data)
      throw new Error("Membership or employee access changed");
    await Promise.all([
      assertEmployeeAccess(billing!, viewer, r.agent_id),
      workspaceEntitlement(billing!, viewer),
    ]);
  }
  const membership = memberships;
  const memberKey = JSON.stringify([l.org_id, r.user_id, r.agent_id]);
  const verifyMember = () =>
    membership.get(memberKey, () =>
      span(db, l, "membership_entitlement", checkMember),
    );
  await verifyMember();
  const accountCache = inventories;
  const accounts = () =>
    accountCache.get(memberKey, async () =>
      ports.accounts
        ? ports.accounts()
        : process.env.COMPOSIO_API_KEY
          ? (await connectedIntegrations(viewer)).accounts
          : [],
    );
  let liveAccounts: Accounts = accountCache.peek(memberKey) ?? [];
  const verified: {
    account: string;
    accountLabel?: string;
    config: string;
    input: string;
    output: string;
    hints: string[];
    tool: string;
    toolkit: string;
    version: string;
  }[] = [];
  let catalog: Awaited<ReturnType<typeof loadCatalog>> = [];
  let catalogByKey = new Map<
    string,
    {
      tool: (typeof catalog)[number];
      input: string;
      output: string;
      effect: ReturnType<typeof classification>;
    }
  >();
  let prepared: Promise<void> | undefined;
  async function populate(discover: boolean) {
    if (!catalog.length)
      catalog = await catalogs.get(l.org_id, () => loadCatalog(db, l.org_id));
    catalogByKey = indexCatalog(catalog);
    const storedCatalog = catalog;
    liveAccounts = discover
      ? await accounts()
      : (accountCache.peek(memberKey) ?? []);
    // Account entitlement lookups are independent. Never parallelize effects here.
    await Promise.all(
      liveAccounts
        .filter((a) => a.authConfigId && mode(a.id) !== "block")
        .map((a) =>
          ports.applicationAccess
            ? ports.applicationAccess(a.slug)
            : assertApplicationAccess(billing!, viewer, a.slug),
        ),
    );
    verified.length = 0;
    for (let offset = 0; offset < liveAccounts.length; offset += 4) {
      await Promise.all(
        liveAccounts.slice(offset, offset + 4).map(async (a) => {
          if (!a.authConfigId || mode(a.id) === "block") return;
          const existing = storedCatalog.filter(
            (t) => t.toolkit === a.slug && t.version !== "latest",
          );
          if (existing.length || !discover) {
            for (const t of existing)
              verified.push({
                account: a.id,
                accountLabel: a.label,
                config: a.authConfigId,
                tool: t.tool,
                toolkit: t.toolkit,
                version: t.version,
                input: catalogByKey.get(toolKey(t))!.input,
                output: catalogByKey.get(toolKey(t))!.output,
                hints: Array.isArray(t.effect_hints)
                  ? t.effect_hints.filter(
                      (x): x is string => typeof x === "string",
                    )
                  : [],
              });
            return;
          }
          for await (const page of catalogPages(
            a.authConfigId,
            a.slug,
            undefined,
            undefined,
            JSON.stringify([l.org_id, r.user_id, r.agent_id]),
          )) {
            const rows = page.map((t) => {
              const output = outputContract(t.output_parameters);
              return {
                tool: t.slug,
                version: t.version,
                schema: t.input_parameters,
                output_schema: output.schema,
                output_shape: output.shape,
                hints: t.tags ?? [],
                description: t.description ?? t.name,
                scope: a.slug + "." + t.slug,
              };
            });
            await db.query(
              `insert into public.rt_tool_catalog(org_id,toolkit,tool,version,schema,output_schema,output_shape,effect_hints,description,scope)
        select $1,$2,tool,version,schema,output_schema,output_shape,hints,description,scope from jsonb_to_recordset($3::jsonb) as c(tool text,version text,schema jsonb,output_schema jsonb,output_shape text,hints jsonb,description text,scope text)
        on conflict(org_id,toolkit,tool,version) do nothing`,
              [l.org_id, a.slug, JSON.stringify(rows)],
            );
            for (const t of rows)
              verified.push({
                account: a.id,
                accountLabel: a.label,
                config: a.authConfigId,
                tool: t.tool,
                toolkit: a.slug,
                version: t.version,
                input: hash(t.schema as Json),
                output: hash(t.output_schema as Json),
                hints: t.hints,
              });
          }
        }),
      );
    }
    if (discover && !storedCatalog.length)
      catalog = await loadCatalog(db, l.org_id);
    catalogByKey = indexCatalog(catalog);
  }
  if (automation || shadow) await populate(true);
  else if (liveAccounts.length && catalogs.peek(l.org_id)) {
    catalog = catalogs.peek(l.org_id)!;
    await populate(false);
  }
  const prepareCapabilities = () =>
    (prepared ??= span(db, l, "tool_retrieval", () => populate(true)).catch(
      (error) => {
        prepared = undefined;
        throw error;
      },
    ));
  async function authority(org: string): Promise<Authority> {
    if (org !== l.org_id) throw new Error("Wrong organization");
    await verifyMember();
    const live = liveAccounts;
    const modes = new Map(live.map((a) => [a.id, mode(a.id)]));
    const bindings = new Map(
      live
        .filter((a) => a.authConfigId && modes.get(a.id) !== "block")
        .map((a) => [a.id, a]),
    );
    const scopes = new Set<string>();
    const grants = verified.filter((g) => {
      const metadata = catalogByKey.get(toolKey(g)),
        account = bindings.get(g.account);
      const valid =
        !!metadata &&
        metadata.input === g.input &&
        metadata.output === g.output &&
        metadata.effect ===
          classification({ ...metadata.tool, effect_hints: g.hints }) &&
        account?.authConfigId === g.config &&
        account.slug === g.toolkit &&
        (modes.get(g.account) !== "read" || metadata.effect === "READ");
      if (valid) scopes.add(metadata!.tool.scope);
      return valid;
    });
    return {
      org,
      accounts: [...bindings.values()].map((a) => ({
        account: a.id,
        toolkit: a.slug,
        label: a.label || a.slug,
      })),
      limits: config!.limits,
      grants,
      scopes: [...scopes],
    };
  }

  return {
    prepareCapabilities,
    // Organization metadata selects a tier, never an account or a grant.
    routingIndex: () =>
      routingIndexes.get(l.org_id, () =>
        db.query<Pick<Catalog[number], "toolkit" | "tool" | "description">>(
          "select distinct on (toolkit,tool) toolkit,tool,description from public.rt_tool_catalog where org_id=$1 and version<>'latest' order by toolkit,tool,version desc",
          [l.org_id],
        ),
      ),
    catalog: async () => catalog,
    inventoryKnown: accountCache.peek(memberKey) !== undefined,
    authority,
    gateway:
      ports.gateway ??
      openRouterTransport(process.env.OPENROUTER_API_KEY ?? ""),
    needsApproval: (a) => requiresSensitiveConfirmation(a.tool),
    resolveIdentifiers: async (opts) => {
      const handler = getHandlerForTool(opts.toolkit, opts.toolSlug);
      const fields = handler.accountScopedParamNames.filter((p) =>
        Object.hasOwn(opts.toolInputParameters?.properties ?? {}, p),
      );
      const ids = new Set<string>();
      if (fields.length) {
        accountCache.invalidate(memberKey);
        membership.invalidate(memberKey);
        await verifyMember();
        liveAccounts = await accounts();
        if (
          !(await authority(l.org_id)).grants.some(
            (g) => g.account === opts.accountId && g.tool === opts.toolSlug,
          )
        )
          throw new Error("Account access changed");
        const account = await getComposio().connectedAccounts.get(
          opts.accountId,
        );
        for (const part of [account.state, account.params, account.data])
          for (const f of fields) {
            const v = (part as Record<string, unknown> | undefined)?.[f];
            if (typeof v === "string" || typeof v === "number")
              ids.add(String(v));
          }
        if (ids.size !== 1)
          throw new Error("Account identifier requires clarification");
      }
      return resolveAndBindAccountIdentifiers({
        ...opts,
        verifiedOrganizations: [...ids].map((organization_id) => ({
          organization_id,
          is_default_org: true,
        })),
      });
    },
    provider: {
      async execute(c, effectIdentity) {
        accountCache.invalidate(memberKey);
        membership.invalidate(memberKey);
        await verifyMember();
        liveAccounts = await accounts();
        const accountId = c.account!,
          args = c.args as Record<string, Json>,
          write = c.mode === "write";
        const granted = (await authority(l.org_id)).grants.find(
          (g) =>
            g.toolkit === c.toolkit &&
            g.tool === c.tool &&
            g.account === accountId &&
            g.version === c.version,
        );
        if (!granted) throw new ToolError(403, true);
        const bound = verified.find(
          (g) => g.account === accountId && g.tool === c.tool,
        )!;
        let tool;
        for await (const page of catalogPages(
          bound.config,
          c.toolkit,
          c.tool,
          c.version,
        )) {
          tool = page.find((t) => t.slug === c.tool && t.version === c.version);
          if (tool) break;
        }
        const stored = catalog.find(
          (t) =>
            t.tool === c.tool &&
            t.toolkit === c.toolkit &&
            t.version === c.version,
        )!;
        if (
          !tool ||
          hash(tool.input_parameters as Json) !== hash(stored.schema) ||
          hash(outputContract(tool.output_parameters).schema) !==
            hash(stored.output_schema) ||
          classification({ ...stored, effect_hints: tool.tags ?? [] }) !==
            classification(stored)
        )
          throw new ToolError(403, true);
        await assertApplicationAccess(billing!, viewer, c.toolkit);
        if (isSheetValueReader(tool)) assertSheetReadScope(r.objective, args);
        if (requiresMailConfirmation(c.tool)) {
          if (
            leadCampaignObjective(r.objective) ||
            bulkMailSend(r.objective, args)
          )
            throw new ToolError(403, true);
          if (c.tool.toUpperCase().includes("REPLY")) {
            const reads = await db.query<{ tool: string; data: Json }>(
              `select e.tool,coalesce(a.content,s.summary) data from public.rt_receipts s join public.rt_effects e on (e.org_id,e.id)=(s.org_id,s.effect_id)
            join public.rt_runs rr on (rr.org_id,rr.id)=(e.org_id,e.run_id) left join public.rt_artifacts a on (a.org_id,a.id)=(s.org_id,s.artifact_id)
            where e.org_id=$1 and rr.user_id=$2 and (rr.conversation_id=$3 or ($3 is null and rr.id=$5)) and e.account_id=$4 and e.effect='read' and e.status='succeeded'`,
              [l.org_id, r.user_id, r.conversation_id, accountId, l.id],
            );
            if (
              gmailReplyEvidence(
                {
                  tool: c.tool,
                  toolkit: c.toolkit,
                  version: c.version,
                  accountId,
                  args,
                  write,
                  approval: true,
                },
                reads.map((x) => ({
                  action: {
                    tool: x.tool,
                    toolkit: c.toolkit,
                    accountId,
                    write: false,
                  },
                  output: { successful: true, data: x.data },
                })),
              ).error
            )
              throw new ToolError(403, true);
          }
        }
        await reserveBeforeMessagingDispatch(
          billing!,
          viewer,
          c.tool,
          args,
          write,
        );
        await db.transaction(async (tx) => {
          await lockLease(tx, l);
          if (
            (write || requiresSensitiveConfirmation(c.tool)) &&
            !(await currentApproval(
              tx,
              l,
              c.node,
              actionHash(
                {
                  tool: c.tool,
                  toolkit: c.toolkit,
                  account: accountId,
                  version: c.version,
                  args,
                },
                args,
              ),
              effectIdentity,
            ))
          )
            throw new ToolError(403, true);
        });
        const result = await dispatchIntegrationAction(
          viewer,
          { accountId, args, tool: c.tool, version: c.version },
          c.signal ?? AbortSignal.timeout(30000),
          {
            engine: "runtime",
            key: r.key,
            write,
            lease: l,
            itemKey: effectIdentity,
          },
        );
        return providerEvidence(result, write, stored.output_schema);
      },
    },
  };
}
