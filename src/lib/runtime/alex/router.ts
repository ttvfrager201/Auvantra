import type { Authority, CatalogTool } from "../validator";
import { hash } from "../effects";

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
const stop = new Set(
  "a an the and to of for in on it with you can please me my".split(" "),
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
  return auth.grants
    .flatMap((grant) => {
      const tool = catalog.find(
        (t) =>
          t.toolkit === grant.toolkit &&
          t.tool === grant.tool &&
          t.version === grant.version &&
          auth.scopes.includes(t.scope),
      );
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
) {
  return ranked(objective, tools, (t) =>
    [
      t.tool,
      t.toolkit,
      t.description,
      Object.keys(t.schema.properties ?? {}).join(" "),
    ].join(" "),
  )
    .slice(0, width)
    .map((x) => x.row);
}
export type Tier = "T0" | "T1" | "T2" | "T3";
export function route(
  objective: string,
  tools: Capability[],
  history: string[],
  entities: string[],
  workflows: string[],
): Tier {
  const corpus = [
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
  if (matches.some((x) => x.row.type === "plan")) return "T2";
  if (matches.length || (history.length && tools.length)) return "T1";
  return "T0";
}
