/** Storage and model context have different budgets. Keep usable source records
 * for deterministic processing without putting them all into Gemini. */
export function durableToolData(value: unknown, maxBytes = 400000) {
  let remaining = maxBytes;
  let truncated = false;
  const ancestors = new Set<object>();
  const charge = (bytes: number) => {
    if (bytes > remaining) {
      truncated = true;
      return false;
    }
    remaining -= bytes;
    return true;
  };
  const walk = (v: unknown, depth: number): unknown => {
    if (depth > 12) {
      truncated = true;
      return null;
    }
    if (v === null || typeof v !== "object") {
      let primitive = v;
      if (typeof primitive === "string" && primitive.length > 60000) {
        primitive = primitive.slice(0, 60000);
        truncated = true;
      }
      const json = JSON.stringify(primitive) ?? "null";
      return charge(Buffer.byteLength(json) + 1) ? primitive : null;
    }
    if (ancestors.has(v)) {
      truncated = true;
      return null;
    }
    ancestors.add(v);
    charge(2);
    let result: unknown;
    if (Array.isArray(v)) {
      const rows: unknown[] = [];
      for (let i = 0; i < Math.min(v.length, 10000); i++) {
        if (remaining < 4) {
          truncated = true;
          break;
        }
        rows.push(walk(v[i], depth + 1));
      }
      if (rows.length !== v.length) truncated = true;
      result = rows;
    } else {
      const entries = Object.entries(v).filter(
        ([key]) =>
          !/(^|_)(authorization|access_token|refresh_token|api_key|apikey|password|secret|credentials|client_secret|private_key)($|_)/i.test(
            key,
          ),
      );
      const safe: Record<string, unknown> = {};
      if (entries.length > 100) truncated = true;
      // Preserve continuation metadata before potentially oversized collections.
      for (const [key, item] of entries
        .slice(0, 100)
        .sort(
          ([a, av], [b, bv]) =>
            Number(!!av && typeof av === "object") -
            Number(!!bv && typeof bv === "object"),
        )) {
        if (!charge(Buffer.byteLength(JSON.stringify(key)) + 1)) break;
        Object.defineProperty(safe, key, {
          value: walk(item, depth + 1),
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      result = safe;
    }
    ancestors.delete(v);
    return result;
  };
  const data = walk(value, 0);
  return { data, truncated };
}
