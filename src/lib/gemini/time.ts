const pacific = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export function quotaDay(now: number): string {
  return pacific.format(new Date(now));
}
/** Search for the next local date boundary, so both 23- and 25-hour days are correct. */
export function nextQuotaReset(now: number): number {
  const day = quotaDay(now);
  let low = now,
    high = now + 27 * 3600000;
  while (high - low > 1) {
    const mid = Math.floor((high + low) / 2);
    if (quotaDay(mid) === day) low = mid;
    else high = mid;
  }
  return high;
}
