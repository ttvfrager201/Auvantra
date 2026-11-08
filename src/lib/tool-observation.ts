import { pageState } from "./pagination-evidence";
/** Structural evidence index. Paths refer to the bounded, durable provider receipt. */
export function observeToolResult(data: unknown) {
  const metadata: string[] = [];
  const collections: {
    path: string;
    count: number;
    kind: "metadata" | "records";
  }[] = [];
  const content: string[] = [];
  const pagination: Record<string, unknown> = {};
  const errors: string[] = [];
  const actionReceipts: string[] = [];
  const walk = (
    value: unknown,
    path: string,
    depth: number,
    metadataParent = false,
  ) => {
    if (depth > 8 || value == null) return;
    const key = path.split(".").at(-1) || "";
    const isRecordContent =
      /^(values|rows|rowData|messages|items|events|records)$/i.test(key);
    const isMetadata =
      !isRecordContent &&
      (metadataParent ||
        /^(metadata|properties|schema|schemas|sheets|columns|fields|capabilities)$/i.test(
          key,
        ));
    if (Array.isArray(value)) {
      collections.push({
        path,
        count: value.length,
        kind: isMetadata ? "metadata" : "records",
      });
      value
        .slice(0, 5)
        .forEach((v, i) => walk(v, `${path}.${i}`, depth + 1, isMetadata));
      return;
    }
    if (typeof value === "object") {
      Object.entries(value)
        .slice(0, 80)
        .forEach(([k, v]) => walk(v, `${path}.${k}`, depth + 1, isMetadata));
      return;
    }
    if (
      /^(next.*(cursor|token|page)|has_more|hasMore|nextLink|next_page_token)$/i.test(
        key,
      )
    )
      pagination[path] = value;
    else if (/^(error|error_message)$/i.test(key) && value) errors.push(path);
    else if (/^(id|.*_id|status|success|successful)$/i.test(key))
      actionReceipts.push(path);
    else if (isMetadata) metadata.push(path);
    else if (/^(body|text|content|snippet|values|message)$/i.test(key))
      content.push(path);
  };
  walk(data, "data", 0);
  return {
    metadata: metadata.slice(0, 30),
    collections: collections.slice(0, 30),
    content: content.slice(0, 30),
    pagination,
    continuation: pageState(data),
    errors,
    actionReceipts: actionReceipts.slice(0, 30),
    instruction:
      "Metadata describes resources; it is not their row or message content. Collection counts describe only this returned page. Action receipt fields alone do not prove the user's objective. Follow pagination or dependent reads when needed; verify every claimed outcome against source evidence.",
  };
}
