import { pageState } from "./pagination-evidence";
/** Deterministic totals over already verified evidence. Values use six decimal
 * places internally; no exchange rates or currency conversions are inferred. */
export function analyzeEvidence(
  data: unknown,
  input: {
    path: string;
    idField: string;
    amountField: string;
    currencyField: string;
  },
  truncated = false,
) {
  const keys = input.path ? input.path.split(".") : [];
  if (keys.some((k) => ["__proto__", "prototype", "constructor"].includes(k)))
    throw new Error("Invalid evidence path.");
  let records = data;
  for (const key of keys)
    records =
      records && typeof records === "object" && Object.hasOwn(records, key)
        ? (records as Record<string, unknown>)[key]
        : undefined;
  if (!Array.isArray(records) || records.length > 10000)
    throw new Error("Choose a verified record array with at most 10000 rows.");
  const seen = new Map<string, string>();
  const totals = new Map<string, bigint>();
  for (const row of records) {
    if (!row || typeof row !== "object")
      throw new Error("Every row must be a record.");
    const id = row[input.idField];
    const amount = String(row[input.amountField]);
    const currency = row[input.currencyField];
    if (!["string", "number"].includes(typeof id) || !String(id))
      throw new Error(
        "Stable record identifiers are required for deduplication.",
      );
    if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency))
      throw new Error(
        "Each record needs an explicit three-letter currency code.",
      );
    if (!/^-?\d{1,15}(?:\.\d{1,6})?$/.test(amount))
      throw new Error(
        "Amounts must be plain decimals with at most six decimal places; convert provider units explicitly first.",
      );
    const signature = currency + ":" + amount;
    if (seen.has(String(id))) {
      if (seen.get(String(id)) !== signature)
        throw new Error(
          "Conflicting observations for the same record; retrieve current evidence.",
        );
      continue;
    }
    seen.set(String(id), signature);
    const [whole, fraction = ""] = amount.replace("-", "").split(".");
    const value =
      (BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, "0"))) *
      (amount.startsWith("-") ? -1n : 1n);
    totals.set(currency, (totals.get(currency) || 0n) + value);
  }
  return {
    records: seen.size,
    duplicateRows: records.length - seen.size,
    partial: truncated || pageState(data).hasMore,
    totals: [...totals].map(([currency, value]) => {
      const abs = value < 0n ? -value : value;
      return {
        currency,
        amount: `${value < 0n ? "-" : ""}${abs / 1000000n}.${String(abs % 1000000n).padStart(6, "0")}`,
      };
    }),
    instruction:
      "Totals apply only to these observed records and their original units. Partial results do not establish an all-record total. No currency conversion was performed.",
  };
}
