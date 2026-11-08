export type CompletedJobNotification = {
  id: string;
  objective: string;
  updated_at: string;
};
export type ReadJobNotifications = Record<string, string>;
export function unreadJobNotifications(
  jobs: CompletedJobNotification[],
  read: ReadJobNotifications,
) {
  return jobs.filter(
    (job) =>
      !read[job.id] || Date.parse(read[job.id]) < Date.parse(job.updated_at),
  );
}
export function parseReadJobNotifications(
  value: string | null,
): ReadJobNotifications {
  try {
    const parsed: unknown = JSON.parse(value || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([, timestamp]) =>
          typeof timestamp === "string" &&
          Number.isFinite(Date.parse(timestamp)),
      ),
    );
  } catch {
    return {};
  }
}

export function acknowledgeJobNotifications(
  read: ReadJobNotifications,
  jobs: Pick<CompletedJobNotification, "id" | "updated_at">[],
): ReadJobNotifications {
  const next = { ...read };
  for (const job of jobs) {
    if (!next[job.id] || Date.parse(job.updated_at) >= Date.parse(next[job.id]))
      next[job.id] = job.updated_at;
  }
  return Object.fromEntries(
    Object.entries(next)
      .sort((a, b) => Date.parse(b[1]) - Date.parse(a[1]))
      .slice(0, 500),
  );
}
