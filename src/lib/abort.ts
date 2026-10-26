/** Bound an awaited operation even when its implementation ignores cancellation. */
export function abortable<T>(
  operation: PromiseLike<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () =>
      reject(
        signal.reason ?? new DOMException("Operation aborted", "AbortError"),
      );
    if (signal.aborted) {
      // Observe a late rejection from an operation that already started.
      Promise.resolve(operation).catch(() => {});
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(operation).then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}
