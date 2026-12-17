import { runtimeLog, errorCode } from "../telemetry";
export interface ChatJob {
  org_id: string;
  user_id: string;
  id: string;
}
// One in-flight turn per org reserves capacity for other tenants. The database
// still enforces organization limits and fences every individual lease.
export class TurnPool {
  private active = new Map<string, { org: string; done: Promise<void> }>();
  private lastOrg: string | undefined;
  constructor(readonly limit = 4) {
    if (!Number.isInteger(limit) || limit < 2 || limit > 16)
      throw new Error("Invalid turn concurrency");
  }
  get size() {
    return this.active.size;
  }
  submit(jobs: ChatJob[], run: (job: ChatJob) => Promise<void>) {
    const groups = new Map<string, ChatJob[]>();
    for (const job of jobs) {
      if (this.active.has(job.id)) continue;
      const group = groups.get(job.org_id) ?? [];
      group.push(job);
      groups.set(job.org_id, group);
    }
    const orgs = [...groups.keys()];
    const pivot = orgs.indexOf(this.lastOrg ?? "");
    const ordered = [...orgs.slice(pivot + 1), ...orgs.slice(0, pivot + 1)];
    for (const org of ordered) {
      if (this.active.size >= this.limit) break;
      if ([...this.active.values()].some((a) => a.org === org)) continue;
      const job = groups.get(org)![0];
      const done = Promise.resolve()
        .then(() => run(job))
        .catch((error) =>
          runtimeLog({
            event: "worker_job_failed",
            org: job.org_id,
            run: job.id,
            ok: false,
            code: errorCode(error),
          }),
        )
        .finally(() => {
          this.active.delete(job.id);
        });
      this.active.set(job.id, { org, done });
      this.lastOrg = org;
    }
  }
  async drain() {
    await Promise.all([...this.active.values()].map((a) => a.done));
  }
}
