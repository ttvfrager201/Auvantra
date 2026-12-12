import type { Config, Model } from "../../../src/lib/runtime/gateway/policy";
const free = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, request: 0 };
export const fakeModel = (id: string): Model => ({
  id,
  endpoint: "fixture",
  contextTokens: 32000,
  outputTokens: 100,
  framingTokens: 32,
  capabilities: {
    structured: true,
    tools: true,
    stream: true,
    efforts: ["low"],
  },
  rates: { ...free },
  ceiling: { ...free },
});
export const fakePolicy: Config = {
  pricingVersion: "fixture-v1",
  tiers: { haiku: [fakeModel("cheap")], sonnet: [fakeModel("complex")] },
  failuresForEscalation: 2,
  maxAttempts: 4,
  capacityRetries: 1,
  purchaseFeeBps: 0,
  timeoutMs: 30000,
};
export const fakeBudgets = {
  orgPeriodMicros: 100000,
  defaultRunMicros: 10000,
  unpricedToolBoundMicros: 10,
};
