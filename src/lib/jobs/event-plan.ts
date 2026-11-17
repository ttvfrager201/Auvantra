import "server-only";
import { z } from "zod";
import { getComposio } from "../composio";
import { AppError } from "../security";
import { rankAppTools } from "../app-tool-result";
import { generate, rejectSecrets } from "../workflows/services";
import { validateToolArguments } from "../workflows/tool-contract";
import { sanitizeToolSchemaForLLM } from "../account-identifier-resolver";
import type { JobInput } from "./schema";
export type EventAccount = { accountId: string; toolkit: string; name: string };
/** The customer describes when work should happen; the employee selects actual supported capabilities. */
export async function planJobEvent(
  input: JobInput,
  accounts: EventAccount[],
  signal: AbortSignal,
) {
  if (input.limits.modelCalls < 2)
    throw new AppError(
      "App-event setup needs at least two Gemini requests. Increase the request budget in Advanced.",
      422,
    );
  const sdk = getComposio();
  let modelCalls = 0;
  const meter = () => {
    modelCalls++;
  };
  let selected: { account: EventAccount; slug: string };
  if (input.event) {
    const account = accounts.find(
      (a) => a.accountId === input.event!.accountId,
    );
    if (!account)
      throw new AppError("The event account is not authorized.", 403);
    selected = { account, slug: input.event.slug };
  } else {
    const types: Awaited<ReturnType<typeof sdk.triggers.listTypes>>["items"] =
      [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const result = await sdk.triggers.listTypes(
        {
          toolkits: [...new Set(accounts.map((a) => a.toolkit))],
          limit: 100,
          ...(cursor ? { cursor } : {}),
        },
        { signal },
      );
      types.push(
        ...result.items.filter((t) =>
          accounts.some((a) => a.toolkit === t.toolkit.slug),
        ),
      );
      cursor = result.nextCursor || undefined;
      if (!cursor) break;
    }
    const candidates = rankAppTools(types, input.objective)
      .slice(0, 30)
      .flatMap((type) =>
        accounts
          .filter((a) => a.toolkit === type.toolkit.slug)
          .map((account) => ({ account, type })),
      );
    if (!candidates.length)
      throw new AppError(
        "None of the connected apps exposes a supported event for this job. Use a daily or weekly schedule, or connect the app that produces the event.",
        422,
      );
    const keys = candidates.map((_, index) => String(index));
    const choice = await generate(
      {
        objective: input.objective,
        availableEvents: candidates.map((c, i) => ({
          key: String(i),
          app: c.account.name,
          name: c.type.name,
          description: c.type.description.slice(0, 1200),
        })),
        rules:
          "Select the actual supported event that should START this job, not an action the job performs later. Match the objective to the connected app and event semantics. Never invent an event or choose an unrelated substitute. Choose unavailable and explain the missing capability when none matches. Only ask for missing business context, never ask the customer to choose a tool slug or API event.",
      },
      z.object({
        event: z.enum(["unavailable", ...keys]),
        reason: z.string().max(1000),
      }),
      signal,
      meter,
    );
    if (choice.event === "unavailable")
      throw new AppError(
        choice.reason ||
          "No connected app event matches this objective. Use a schedule instead.",
        422,
      );
    const match = candidates[Number(choice.event)];
    selected = { account: match.account, slug: match.type.slug };
  }
  const type = await sdk.triggers.getType(selected.slug, { signal });
  if (type.toolkit.slug !== selected.account.toolkit)
    throw new AppError(
      "The selected event does not belong to the authorized app.",
      403,
    );
  // New Gmail notifications need no grade template or subject filter. Read and
  // analyze the message after delivery; use only fields confirmed by this schema.
  const properties = (
    type.config as { properties?: Record<string, { type?: string }> }
  ).properties;
  if (
    type.slug === "GMAIL_NEW_GMAIL_MESSAGE" &&
    properties?.query?.type === "string" &&
    properties?.userId?.type === "string"
  ) {
    const sender = input.objective.match(
      /\bfrom\s*:?\s*([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i,
    )?.[1];
    const config = {
      userId: "me",
      ...(sender ? { query: `from:${sender.toLowerCase()}` } : {}),
    };
    validateToolArguments(type.config, config);
    return { account: selected.account, type, config, modelCalls };
  }
  const configuration = await generate(
    {
      objective: input.objective,
      event: { name: type.name, description: type.description },
      configurationSchema: sanitizeToolSchemaForLLM(
        type.toolkit?.slug || selected.account.toolkit,
        type.config,
      ),
      instructions: type.instructions,
      rules:
        "Return a valid trigger configuration using documented defaults and constraints explicitly present in the objective. Do not invent resource IDs. If a required business detail is missing, put a concise question in missing, such as which channel or project to watch. Never ask the user for JSON, API parameters, or event slugs. This step configures only what event starts the job. Do not ask how to extract grades, which grade keywords to use, how to parse email bodies, or how to perform downstream work. An unambiguous percentage such as 95% already defines a numerical grade and needs no special keyword or template.",
    },
    z.object({
      configurationJson: z.string().max(10000),
      missing: z.string().max(1000),
    }),
    signal,
    meter,
  );
  const parsingQuestion =
    /(?:extract|pars|keyword|format|numerical|subject|pattern).*(?:grade|score|percentage)|(?:grade|score|percentage).*(?:extract|pars|keyword|format|numerical|subject|pattern)/i.test(
      configuration.missing,
    );
  if (configuration.missing && !parsingQuestion)
    throw new AppError(configuration.missing, 422);
  const config = z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(configuration.configurationJson));
  rejectSecrets(config);
  validateToolArguments(type.config, config);
  return { account: selected.account, type, config, modelCalls };
}
