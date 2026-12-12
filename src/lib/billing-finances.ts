export const TARGET_MARGIN = 0.85;
export type CostObservation = {
  category: string;
  cost_usd: number | string | null;
  cost_status: string;
};
export function financialSummary(
  priceCents: number,
  subscribers: number,
  costs: CostObservation[],
) {
  const revenue = (priceCents * subscribers) / 100;
  const categories = ["ai", "integration", "stripe", "infrastructure"];
  const missing = categories.filter(
    (category) =>
      !costs.some((c) => c.category === category && c.cost_usd !== null),
  );
  const unknown = costs.filter(
    (c) => c.cost_usd === null || c.cost_status === "unknown",
  ).length;
  const recorded = costs.reduce(
    (sum, c) => sum + (c.cost_usd === null ? 0 : Number(c.cost_usd)),
    0,
  );
  const complete = missing.length === 0 && unknown === 0;
  const verified = complete && costs.every((c) => c.cost_status === "verified");
  return {
    subscribers,
    revenue,
    targetMargin: TARGET_MARGIN,
    targetDirectCostPerSubscriber: (priceCents / 100) * (1 - TARGET_MARGIN),
    targetContributionPerSubscriber: (priceCents / 100) * TARGET_MARGIN,
    recordedCost: recorded,
    costsByCategory: Object.fromEntries(
      categories.map((category) => [
        category,
        costs.some((c) => c.category === category && c.cost_usd !== null)
          ? costs
              .filter((c) => c.category === category && c.cost_usd !== null)
              .reduce((sum, c) => sum + Number(c.cost_usd), 0)
          : null,
      ]),
    ),
    contributionPerSubscriber:
      complete && subscribers > 0 ? (revenue - recorded) / subscribers : null,
    unknownObservations: unknown,
    missingCategories: missing,
    complete,
    verified,
    contribution: complete ? revenue - recorded : null,
    margin: complete && revenue > 0 ? (revenue - recorded) / revenue : null,
    marginAlert: recorded > revenue * (1 - TARGET_MARGIN),
  };
}
