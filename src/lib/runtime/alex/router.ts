import { classification, type Authority, type CatalogTool } from "../validator";
import { hash } from "../effects";

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
const stop = new Set(
  "a an the and to of for in on it with you can please me my what whats is are i do does have how which who when why".split(
    " ",
  ),
);
function words(text: string) {
  return [
    ...segmenter.segment(
      text.normalize("NFKC").toLocaleLowerCase().replaceAll("_", " "),
    ),
  ]
    .filter((x) => x.isWordLike && !stop.has(x.segment))
    .map((x) => x.segment);
}
export function ranked<T>(
  query: string,
  rows: T[],
  describe: (row: T) => string,
) {
  const docs = rows.map((row) => words(describe(row))),
    terms = [...new Set(words(query))];
  const average =
    docs.reduce((n, d) => n + d.length, 0) / Math.max(docs.length, 1) || 1;
  const frequencies = terms.map(
    (t) => docs.filter((d) => d.includes(t)).length,
  );
  return rows
    .map((row, i) => {
      const d = docs[i];
      const score = terms.reduce((sum, t, j) => {
        const count = d.filter((w) => w === t).length;
        return (
          sum +
          (Math.log(
            1 + (rows.length - frequencies[j] + 0.5) / (frequencies[j] + 0.5),
          ) *
            count *
            2.2) /
            (count + 1.2 * (0.25 + (0.75 * d.length) / average))
        );
      }, 0);
      return { row, score };
    })
    .sort((a, b) => b.score - a.score);
}
export function capabilities(catalog: CatalogTool[], auth: Authority) {
  const indexed = new Map(
    catalog.map((t) => [JSON.stringify([t.toolkit, t.tool, t.version]), t]),
  );
  const scopes = new Set(auth.scopes);
  return auth.grants
    .flatMap((grant) => {
      const candidate = indexed.get(
        JSON.stringify([grant.toolkit, grant.tool, grant.version]),
      );
      const tool =
        candidate && scopes.has(candidate.scope) ? candidate : undefined;
      if (!tool) return [];
      return [
        {
          ...tool,
          account: grant.account,
          accountLabel: grant.accountLabel ?? grant.account,
          name:
            "app_" +
            hash([
              grant.toolkit,
              grant.tool,
              grant.version,
              grant.account,
            ]).slice(0, 20),
        },
      ];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
export type Capability = ReturnType<typeof capabilities>[number];
export function ambiguousAccount(
  tool: Pick<Capability, "tool" | "toolkit" | "version" | "account">,
  catalog: Capability[],
  objective: string,
) {
  const choices = catalog.filter(
    (t) =>
      t.tool === tool.tool &&
      t.toolkit === tool.toolkit &&
      t.version === tool.version,
  );
  if (choices.length < 2) return false;
  const normalized = " " + words(objective).join(" ") + " ";
  const selected = choices.filter((t) =>
    [t.account, t.accountLabel].some((label) => {
      const phrase = words(label).join(" ");
      return phrase.length > 0 && normalized.includes(" " + phrase + " ");
    }),
  );
  return selected.length !== 1 || selected[0].account !== tool.account;
}
export function retrieve(
  objective: string,
  tools: Capability[],
  width: number,
  expand = false,
) {
  const rankedTools = ranked(objective, tools, (t) =>
    [
      t.tool,
      t.toolkit,
      t.description,
      Object.keys(t.schema.properties ?? {}).join(" "),
    ].join(" "),
  );
  if (expand) return rankedTools.slice(0, width).map((x) => x.row);
  const families = new Set<string>();
  const relevant = rankedTools.filter((x) => x.score > 0);
  const candidates = relevant.length ? relevant : rankedTools;
  const currentReads = new Set(
    candidates
      .filter(
        ({ row: t }) =>
          classification(t) === "READ" &&
          !t.description?.toLowerCase().startsWith("deprecated"),
      )
      .map(({ row: t }) => JSON.stringify([t.toolkit, t.account])),
  );
  return candidates
    .filter(({ row: t }) => {
      if (classification(t) !== "READ") return true;
      if (
        t.description?.toLowerCase().startsWith("deprecated") &&
        currentReads.has(JSON.stringify([t.toolkit, t.account]))
      )
        return false;
      const tokens = words(t.tool).filter((w) => w !== t.toolkit.toLowerCase());
      const output = t.output_schema;
      const collectionFields =
        output.properties &&
        typeof output.properties === "object" &&
        !Array.isArray(output.properties)
          ? Object.entries(output.properties)
              .filter(
                ([, v]) =>
                  v &&
                  typeof v === "object" &&
                  !Array.isArray(v) &&
                  v.type === "array",
              )
              .map(([k]) => k)
              .sort()
          : [];
      const verbs = [
        "list",
        "search",
        "find",
        "enumerate",
        ...(collectionFields.length || output.type === "array"
          ? ["fetch", "get", "retrieve"]
          : []),
      ];
      if (!tokens.some((w) => verbs.includes(w))) return true;
      const nouns = tokens.filter((w) => !verbs.includes(w));
      if (!nouns.length) return true;
      const required = Array.isArray(t.schema.required)
        ? [...t.schema.required].sort()
        : [];
      const fields = collectionFields.filter(
        (k) => !["items", "data", "results", "records"].includes(k),
      );
      const key = hash([
        t.toolkit,
        t.account,
        fields.length ? fields : nouns.sort(),
        required,
      ]);
      if (families.has(key)) return false;
      families.add(key);
      return true;
    })
    .slice(0, width)
    .map((x) => x.row);
}
export type Tier = "T0" | "T1" | "T2" | "T3";
export function route(
  objective: string,
  tools: Pick<Capability, "toolkit" | "tool" | "description">[],
  history: string[],
  entities: string[],
  workflows: string[],
): Tier {
  const corpus = [
    {
      type: "conversation",
      text: "general knowledge arithmetic percentage math capabilities apps connected connections workspace help",
    },
    {
      type: "followup",
      text: "previous earlier corrected those them instead again",
    },
    ...tools.map((t) => ({
      type: "tool",
      text: [t.toolkit, t.tool, t.description].join(" "),
    })),
    ...entities.map((text) => ({ type: "entity", text })),
    ...history.map((text) => ({ type: "history", text })),
    ...workflows.map((text) => ({ type: "workflow", text })),
    {
      type: "automation",
      text: "automate automation reusable recurring schedule whenever recurring workflow",
    },
    {
      type: "plan",
      text: "aggregate group calculate compare reconcile dependencies across each conditional then",
    },
  ];
  const matches = ranked(objective, corpus, (x) => x.text).filter(
    (x) => x.score > 0,
  );
  if (matches.some((x) => x.row.type === "automation")) return "T3";
  if (!tools.length && !workflows.length) return "T0";
  if (matches[0]?.row.type === "conversation") return "T0";
  if (
    matches.some((x) => x.row.type === "plan") &&
    matches.some((x) => x.row.type === "tool" || x.row.type === "workflow")
  )
    return "T2";
  if (
    matches.some(
      (x) =>
        x.row.type === "tool" ||
        x.row.type === "workflow" ||
        (x.row.type === "followup" && history.length && tools.length),
    )
  )
    return "T1";
  return "T0";
}
