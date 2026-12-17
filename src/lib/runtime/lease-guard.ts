import { performance } from "node:perf_hooks";
import { LeaseLost } from "./store";
import { errorCode, runtimeLog } from "./telemetry";
import type { Lease } from "./store";

export function leaseGuard(
  lease: Lease,
  renew: () => Promise<void>,
  options: {
    intervalMs?: number;
    leaseMs?: number;
    log?: typeof runtimeLog;
  } = {},
) {
  const controller = new AbortController();
  const log = options.log ?? runtimeLog;
  let stopped = false,
    lastSuccess = performance.now(),
    timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<void> = Promise.resolve();
  const fail = () => controller.abort(new LeaseLost());
  const deadline = setTimeout(fail, options.leaseMs ?? 45000);
  let expiry = deadline;
  function schedule() {
    if (!stopped && !controller.signal.aborted)
      timer = setTimeout(() => {
        active = pulse().finally(schedule);
      }, options.intervalMs ?? 10000);
  }
  async function pulse() {
    const start = performance.now();
    try {
      await renew();
      lastSuccess = performance.now();
      clearTimeout(expiry);
      if (!stopped) expiry = setTimeout(fail, options.leaseMs ?? 45000);
      log({
        event: "heartbeat",
        org: lease.org_id,
        run: lease.id,
        attempt: lease.attempt,
        ok: true,
        ms: performance.now() - start,
      });
    } catch (error) {
      log({
        event: "heartbeat_failed",
        org: lease.org_id,
        run: lease.id,
        attempt: lease.attempt,
        ok: false,
        code: errorCode(error),
        ms: performance.now() - start,
      });
      if (
        error instanceof LeaseLost ||
        performance.now() - lastSuccess >= (options.leaseMs ?? 45000)
      )
        fail();
    }
  }
  schedule();
  return {
    signal: controller.signal,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(expiry);
      await active;
    },
  };
}
