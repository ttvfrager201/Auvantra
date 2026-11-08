/** Metadata only: never cache credentials, authorization decisions, or live records. */
export class ChatToolCache {
  private entries = new Map<string, { expires: number; value: unknown }>();
  private epochs = new Map<string, string>();
  scope(identity: string, authorizationFingerprint: string) {
    if (this.epochs.get(identity) !== authorizationFingerprint) {
      for (const key of this.entries.keys())
        if (key.startsWith(identity + "\n")) this.entries.delete(key);
      this.epochs.set(identity, authorizationFingerprint);
    }
    if (this.epochs.size > 500) {
      this.entries.clear();
      this.epochs.clear();
      this.epochs.set(identity, authorizationFingerprint);
    }
    return identity + "\n" + authorizationFingerprint;
  }
  invalidate(scope: string, key: string) {
    this.entries.delete(scope + "\n" + key);
  }
  async get<T>(scope: string, key: string, load: () => Promise<T>): Promise<T> {
    const id = scope + "\n" + key;
    const cached = this.entries.get(id);
    if (cached && cached.expires > Date.now())
      return structuredClone(cached.value) as T;
    // Failed and aborted fetches are never cached across requests.
    const value = await load();
    if (this.entries.size >= 1000)
      this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(id, {
      value: structuredClone(value),
      expires: Date.now() + 300000,
    });
    return value;
  }
}
export const chatToolCache = new ChatToolCache();
export function stableToolKey(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableToolKey).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => JSON.stringify(k) + ":" + stableToolKey(v))
      .join(",")}}`;
  return JSON.stringify(value);
}
