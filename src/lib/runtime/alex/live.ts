import { LimitsSchema } from "../plan";
import { connectedIntegrations } from "../../integrations";
import { getComposio } from "../../composio";
import { permissionMode } from "../../integration-permissions";
import { db as permissions } from "../../db";
import { assertApplicationAccess } from "../../application-entitlements";
import { assertEmployeeAccess, workspaceEntitlement } from "../../billing";
import { workerDatabase } from "../../workflows/services";
import {
  confirmedToolResult,
  validateToolOutput,
} from "../../workflows/tool-contract";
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
import { reserveMessaging } from "../../messaging-budget";
import { openRouterTransport } from "../gateway/openrouter";
import { classification, type Authority, loadCatalog } from "../validator";
import type { Db } from "../db";
import { hash, ToolError, type Json } from "../effects";
import { lockLease, type Lease } from "../store";
import { currentApproval, actionHash, type Services } from "../dispatch";
import type { Viewer } from "../../types";
import { flag } from "./turns";
import { cleanData } from "./context";

async function* catalogPages(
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
        t.input_parameters?.type === "object" &&
        Object.keys(t.output_parameters ?? {}).length > 0,
    );
    cursor = page.next_cursor ?? undefined;
    if (cursor && seen.has(cursor)) throw new Error("Catalog cursor repeated");
    if (cursor) seen.add(cursor);
  } while (cursor);
}
export async function liveServices(
  db: Db,
  l: Lease,
  automation = false,
  shadow = false,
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
  const billing = workerDatabase(),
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
  async function verifyMember() {
    const m = await billing
      .from("organization_members")
      .select("user_id")
      .eq("organization_id", l.org_id)
      .eq("user_id", viewer.id)
      .maybeSingle();
    const a = await billing
      .from("agents")
      .select("id")
      .eq("organization_id", l.org_id)
      .eq("id", r.agent_id)
      .eq("status", "active")
      .is("deleted_at", null)
      .maybeSingle();
    if (m.error || !m.data || a.error || !a.data)
      throw new Error("Membership or employee access changed");
    await assertEmployeeAccess(billing, viewer, r.agent_id);
    await workspaceEntitlement(billing, viewer);
  }
  await verifyMember();
  const accounts = async () =>
    process.env.COMPOSIO_API_KEY
      ? (await connectedIntegrations(viewer)).accounts
      : [];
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
  for (const a of await accounts()) {
    if (
      !a.authConfigId ||
      permissionMode(permissions(), viewer, a.id, r.agent_id) === "block"
    )
      continue;
    await assertApplicationAccess(billing, viewer, a.slug);
    for await (const page of catalogPages(a.authConfigId, a.slug)) {
      const rows = page.map((t) => ({
        tool: t.slug,
        version: t.version,
        schema: t.input_parameters,
        output_schema: t.output_parameters,
        hints: t.tags ?? [],
        description: t.description ?? t.name,
        scope: a.slug + "." + t.slug,
      }));
      await db.query(
        `insert into public.rt_tool_catalog(org_id,toolkit,tool,version,schema,output_schema,effect_hints,description,scope)
        select $1,$2,tool,version,schema,output_schema,hints,description,scope from jsonb_to_recordset($3::jsonb) as c(tool text,version text,schema jsonb,output_schema jsonb,hints jsonb,description text,scope text)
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
  }
  const catalog = await loadCatalog(db, l.org_id);
  async function authority(org: string): Promise<Authority> {
    if (org !== l.org_id) throw new Error("Wrong organization");
    await verifyMember();
    const live = await accounts();
    const grants = verified.filter((g) => {
      const t = catalog.find(
        (x) =>
          x.tool === g.tool &&
          x.toolkit === g.toolkit &&
          x.version === g.version,
      );
      const mode = permissionMode(permissions(), viewer, g.account, r.agent_id);
      return (
        t &&
        hash(t.schema) === g.input &&
        hash(t.output_schema) === g.output &&
        classification(t) === classification({ ...t, effect_hints: g.hints }) &&
        live.some(
          (a) =>
            a.id === g.account &&
            a.authConfigId === g.config &&
            a.slug === g.toolkit,
        ) &&
        mode !== "block" &&
        (mode !== "read" || classification(t) === "READ")
      );
    });
    return {
      org,
      limits: config!.limits,
      grants,
      scopes: catalog
        .filter((t) =>
          grants.some(
            (g) =>
              g.tool === t.tool &&
              g.toolkit === t.toolkit &&
              g.version === t.version,
          ),
        )
        .map((t) => t.scope),
    };
  }
  return {
    authority,
    gateway: openRouterTransport(process.env.OPENROUTER_API_KEY ?? ""),
    needsApproval: (a) => requiresSensitiveConfirmation(a.tool),
    resolveIdentifiers: async (opts) => {
      const handler = getHandlerForTool(opts.toolkit, opts.toolSlug);
      const fields = handler.accountScopedParamNames.filter((p) =>
        Object.hasOwn(opts.toolInputParameters?.properties ?? {}, p),
      );
      const ids = new Set<string>();
      if (fields.length) {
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
          hash(tool.output_parameters as Json) !== hash(stored.output_schema) ||
          classification({ ...stored, effect_hints: tool.tags ?? [] }) !==
            classification(stored)
        )
          throw new ToolError(403, true);
        await assertApplicationAccess(billing, viewer, c.toolkit);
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
        await reserveMessaging(billing, viewer, c.tool, args, write);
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
        ).catch((error: unknown) => {
          const status =
            typeof error === "object" && error !== null && "status" in error
              ? error.status
              : null;
          if (typeof status === "number")
            throw new ToolError(status, status === 401 || status === 403);
          throw error;
        });
        if (!confirmedToolResult(result) || (write && !result.log_id))
          throw new ToolError(502);
        validateToolOutput(stored.output_schema, result.data);
        return {
          summary: cleanData(result.data as Json),
          providerRef: result.log_id ?? undefined,
        };
      },
    },
  };
}
