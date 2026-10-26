export type CallRecord = {
  id: string;
  at: number;
  tokenAt: number;
  tokens: number;
  active: boolean;
  lease: number;
};
export type Bucket = {
  day: string;
  used: number;
  calls: CallRecord[];
  cooldown: number;
  nextAt?: number;
  dailyBlocked?: string;
  disabledUntil?: number;
  reason?: string;
  failures: number;
};
export type UsageEvent = {
  at: number;
  project: string;
  model: string;
  type: "rate_limit" | "fallback" | "error";
  reason: string;
};
export type QuotaState = {
  buckets: Record<string, Bucket>;
  queue: { id: string; expires: number }[];
  events: UsageEvent[];
  keyBlocks?: Record<string, { until: number; reason: string }>;
  active?: { project: string; model: string; key: string };
};
export const emptyQuotaState = (): QuotaState => ({
  buckets: {},
  queue: [],
  events: [],
});
export interface QuotaStore {
  mutate<T>(operation: (state: QuotaState) => T): Promise<T>;
  read(): Promise<QuotaState>;
  kind: string;
}
