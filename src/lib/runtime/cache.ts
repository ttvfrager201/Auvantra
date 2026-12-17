// Bounded process-local single-flight cache. Never use cached data as a dispatch
// authorization: callers must recheck mutable grants at the effect boundary.
export class ShortCache<T> {
  private entries = new Map<
    string,
    { until: number; value: Promise<T>; ready?: T }
  >();
  constructor(
    private ttlMs: number,
    private capacity = 128,
  ) {}
  peek(key: string): T | undefined {
    const entry = this.entries.get(key);
    return entry && entry.until > Date.now() ? entry.ready : undefined;
  }
  invalidate(key: string) {
    this.entries.delete(key);
  }
  get(key: string, load: () => Promise<T>): Promise<T> {
    const cached = this.entries.get(key);
    if (cached && cached.until > Date.now()) return cached.value;
    this.entries.delete(key);
    if (this.entries.size >= this.capacity)
      this.entries.delete(this.entries.keys().next().value!);
    const entry: { until: number; value: Promise<T>; ready?: T } = {
      until: Infinity,
      value: Promise.resolve().then(load),
    };
    this.entries.set(key, entry);
    entry.value.then(
      (value) => {
        entry.ready = value;
        entry.until = Date.now() + this.ttlMs;
      },
      () => {
        if (this.entries.get(key) === entry) this.entries.delete(key);
      },
    );
    return entry.value;
  }
}
