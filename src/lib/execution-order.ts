/** Execute independent operations in bounded waves and retain proposal order.
 * Serial operations are barriers. A rejected wave finishes before control returns.
 */
export async function executeInOrder<T, R>(
  operations: readonly T[],
  independentKey: (operation: T) => string | undefined,
  execute: (operation: T) => Promise<R>,
  signal: AbortSignal,
) {
  const results: R[] = [];
  for (let start = 0; start < operations.length;) {
    signal.throwIfAborted();
    const keys = new Set<string>();
    let end = start;
    while (end < operations.length && end - start < 3) {
      const key = independentKey(operations[end]);
      if (!key || keys.has(key)) break;
      keys.add(key);
      end++;
    }
    end = Math.max(start + 1, end);
    const wave = await Promise.allSettled(
      operations.slice(start, end).map(execute),
    );
    for (const result of wave) {
      if (result.status === "rejected") throw result.reason;
      results.push(result.value);
    }
    start = end;
  }
  return results;
}
