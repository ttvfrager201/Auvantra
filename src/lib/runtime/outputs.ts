import type { Queries } from "./db";
import { hash, type Json } from "./effects";
import {
  pathParts,
  readPath,
  reference,
  templateParts,
  type Context,
  type Expr,
} from "./language";
import type { PlanNode } from "./plan";
import type { Lease } from "./store";

export async function persistOutput(
  tx: Queries,
  lease: Lease,
  node: string,
  value: Json,
  partial = false,
) {
  const encoded = JSON.stringify(value),
    bytes = Buffer.byteLength(encoded);
  let artifact: string | null = null,
    projection = value;
  if (bytes > 4096) {
    const [row] = await tx.query<{ id: string }>(
      `with existing as (select id from public.rt_artifacts where org_id=$1 and run_id=$2 and hash=$5 limit 1),
        added as (insert into public.rt_artifacts(org_id,run_id,content,bytes,hash)
        select $1,$2,$3,$4,$5 where not exists(select 1 from existing) returning id)
        select id from existing union all select id from added`,
      [lease.org_id, lease.id, encoded, bytes, hash(value)],
    );
    artifact = row.id;
    const count = Array.isArray(value)
      ? value.length
      : value && typeof value === "object" && Array.isArray(value.items)
        ? value.items.length
        : null;
    projection = { artifact, count, bytes };
  }
  await tx.query(
    `update public.rt_steps set projection=$4,output_ref=$5,partial=$6
    where org_id=$1 and run_id=$2 and node_id=$3`,
    [
      lease.org_id,
      lease.id,
      node,
      JSON.stringify(projection),
      artifact,
      partial,
    ],
  );
}

// Fetch just the referenced subtree. Wildcard expansion happens over the
// requested array, and never interprets values returned by the provider.
export async function outputPath(
  tx: Queries,
  lease: Lease,
  path: string,
  projectWholeArtifact = false,
): Promise<Json | undefined> {
  const [root, ...tail] = pathParts(path),
    parts = [root, ...tail];
  const wildcard = parts.findIndex((p) => p.many);
  const prefix = parts
    .slice(1, wildcard < 0 ? undefined : wildcard + 1)
    .map((p) => p.key);
  const [row] = await tx.query<{ value: Json; present: boolean }>(
    `select v as value,v is not null as present from (
    select (case when s.output_ref is not null and not $5 then a.content else s.projection end) #> $4::text[] as v
    from public.rt_steps s left join public.rt_artifacts a on a.org_id=s.org_id and a.id=s.output_ref and a.run_id=s.run_id
    where s.org_id=$1 and s.run_id=$2 and s.node_id=$3) projected`,
    [
      lease.org_id,
      lease.id,
      root.key,
      prefix,
      projectWholeArtifact && parts.length === 1 && !root.many,
    ],
  );
  if (!row?.present) return;
  if (wildcard < 0) return row.value;
  const rest = parts
    .slice(wildcard + 1)
    .map((p) => p.key + (p.many ? "[*]" : ""));
  return readPath({ value: row.value }, ["value[*]", ...rest].join("."));
}
export async function nodeContext(
  tx: Queries,
  lease: Lease,
  node: PlanNode,
): Promise<Context> {
  const paths = new Set<string>();
  function visit(value: Json) {
    const binding = reference(value);
    if (binding?.kind === "ref") {
      paths.add(binding.text);
      return;
    }
    if (binding?.kind === "tpl") {
      for (const p of templateParts(binding.text))
        if ("path" in p) paths.add(p.path);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const v of Object.values(value)) visit(v);
  }
  function expression(e: Expr) {
    if ("path" in e) paths.add(e.path);
    else if ("arg" in e) expression(e.arg);
    else if ("args" in e) e.args.forEach(expression);
    else if ("left" in e) {
      expression(e.left);
      expression(e.right);
    }
  }
  const action =
    node.kind === "map"
      ? node.template
      : "action" in node
        ? node.action
        : undefined;
  if (action) {
    visit(action.args);
    if (action.resourceKey !== undefined) visit(action.resourceKey);
  }
  if ("collection" in node) visit(node.collection);
  if (node.kind === "llm") visit(node.input);
  if (node.kind === "branch") {
    expression(node.condition);
    visit(node.then);
    visit(node.otherwise);
  }
  if (node.kind === "filter") expression(node.where);
  if (node.kind === "group" || node.kind === "dedupe") expression(node.key);
  if (node.kind === "map") expression(node.identity);
  if (node.kind === "select") expression(node.value);
  const ctx: Context = Object.create(null);
  const collection =
    "collection" in node ? reference(node.collection) : undefined;
  for (const path of paths) {
    if (pathParts(path)[0].key === "item") continue;
    const v = await outputPath(
      tx,
      lease,
      path,
      !(collection?.kind === "ref" && collection.text === path),
    );
    if (v !== undefined) ctx[path] = v;
  }
  return ctx;
}
