import { paginationEvidenceError } from "./pagination-evidence";
import type { SavedObservation } from "./workflows/receipts";
export type DataEvidence = {
  kind: "metadata" | "table" | "document" | "records" | "collection";
  path: string;
  count?: number;
  timestamps: boolean;
  transactions: boolean;
};
/** Only index bounded receipts. Data remains at the attributed source path. */
export function dataEvidence(data: unknown): DataEvidence[] {
  const result: DataEvidence[] = [];
  const isTimestamp = (key: string, value: unknown) =>
    /^(created_at|updated_at|timestamp|createdAt|updatedAt|date|occurred_at)$/.test(
      key,
    ) &&
    ((typeof value === "number" && Number.isFinite(value) && value > 0) ||
      (typeof value === "string" &&
        value.trim() !== "" &&
        Number.isFinite(Date.parse(value))));
  const walk = (value: unknown, path: string, depth: number) => {
    if (depth > 7 || value === null || typeof value !== "object") return;
    const key = path.split(".").at(-1) || "";
    if (Array.isArray(value)) {
      const rows = value
        .slice(0, 100)
        .filter(
          (v) => v && typeof v === "object" && !Array.isArray(v),
        ) as Record<string, unknown>[];
      const fields = rows.flatMap((r) => Object.keys(r));
      const metadata =
        /^(boards|sheets|files|folders|columns|fields|schemas|toolkits)$/i.test(
          key,
        );
      const transactions =
        !metadata &&
        (/^(transactions|payments|charges|orders|invoices|payment_intents)$/i.test(
          key,
        ) ||
          rows.some(
            (r) =>
              Object.keys(r).some((k) =>
                /^(amount|amount_total|total_price|amount_received)$/i.test(k),
              ) &&
              Object.keys(r).some((k) =>
                /^(status|paid|financial_status)$/i.test(k),
              ),
          ));
      const timestamps = rows.some((r) =>
        Object.entries(r).some(([k, v]) => isTimestamp(k, v)),
      );
      const content = fields.some((k) =>
        /^(body|text|content|message|email|email_address|description|changes|event|type|column_values)$/i.test(
          k,
        ),
      );
      result.push({
        path,
        kind:
          key === "values" && value.every(Array.isArray)
            ? "table"
            : metadata
              ? "metadata"
              : content || transactions
                ? "records"
                : "collection",
        count: value.length,
        timestamps,
        transactions,
      });
      value.slice(0, 5).forEach((v, i) => walk(v, `${path}.${i}`, depth + 1));
    } else {
      const row = value as Record<string, unknown>;
      const fields = Object.keys(row);
      if (
        fields.some(
          (k) =>
            /^(body|text|content|messageText)$/i.test(k) &&
            typeof row[k] === "string" &&
            String(row[k]).trim(),
        )
      )
        result.push({
          path,
          kind: "document",
          timestamps: Object.entries(row).some(([k, v]) => isTimestamp(k, v)),
          transactions: false,
        });
      if (
        fields.some((k) =>
          /^(amount|amount_total|total_price|amount_received)$/i.test(k),
        ) &&
        fields.some((k) => /^(status|paid|financial_status)$/i.test(k))
      )
        result.push({
          path,
          kind: "records",
          count: 1,
          timestamps: Object.entries(row).some(([k, v]) => isTimestamp(k, v)),
          transactions: true,
        });
      Object.entries(row)
        .slice(0, 100)
        .forEach(([k, v]) => walk(v, `${path}.${k}`, depth + 1));
    }
  };
  walk(data, "data", 0);
  return result.slice(0, 80);
}
export function objectiveEvidenceError(
  objective: string,
  observations: SavedObservation[],
) {
  const paginationError = paginationEvidenceError(objective, observations);
  if (paginationError) return paginationError;
  const reads = observations.filter(
    (r) =>
      r.action?.write === false &&
      r.output?.successful === true &&
      !r.output.truncated,
  );
  const evidence = reads.flatMap((r) => dataEvidence(r.output?.data));
  if (
    /\bsales?\b|\bpayments?\b|\btransactions?\b|\brevenue\b/i.test(objective) &&
    !evidence.some((e) => e.transactions)
  )
    return "Transaction content has not been verified. Read actual payment, charge or order records before reporting sales or an absence of sales.";
  if (
    /what.{0,5}new|recent activity|recent changes|what.{0,8}changed/i.test(
      objective,
    ) &&
    !evidence.some(
      (e) => e.kind !== "metadata" && e.kind !== "collection" && e.timestamps,
    ) &&
    !reads.some(
      (r) =>
        /activity|updates|events|changes/i.test(r.action?.tool || "") &&
        dataEvidence(r.output?.data).some(
          (e) => e.count === 0 && e.kind !== "metadata",
        ),
    )
  )
    return "Recent activity has not been verified. Resource listings and board timestamps do not establish recent changes; retrieve timestamped content or an explicit activity result.";
  return undefined;
}
