import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { AppError } from "../security";
import { nextQuotaReset, quotaDay } from "./time";
import type { ManagedSettings } from "./config";
import type { QuotaState, QuotaStore, Bucket } from "./state";
export type Route = { project: string; model: string; key: string };
export type Ticket = { id: string; route: Route; tokens: number };
export type Failure = {
  status?: number;
  daily?: boolean;
  zero?: boolean;
  retryMs?: number;
};
const capacity = () =>
  new AppError(
    "Gemini capacity is temporarily unavailable. Requests are queued only within the response deadline. Please try again shortly.",
    503,
  );
const key = (route: Route) => `${route.project}:${route.model}`;
export class GeminiScheduler {
  constructor(
    public store: QuotaStore,
    public settings: ManagedSettings,
    private now = Date.now,
    private sleep: (ms: number, signal?: AbortSignal) => Promise<unknown> = (
      ms,
      signal,
    ) => delay(ms, undefined, { signal }),
  ) {}
  private clean(state: QuotaState, now: number) {
    state.queue = state.queue.filter((item) => item.expires > now);
    if (state.active)
      state.active = {
        project: state.active.project,
        model: state.active.model,
        key: state.active.key,
      };
    state.events = state.events
      .filter((event) => event.at > now - 86400000)
      .slice(-100);
    for (const bucket of Object.values(state.buckets))
      bucket.calls = bucket.calls.filter(
        (call) =>
          call.tokenAt > now - 60000 || (call.active && call.lease > now),
      );
  }
  private bucket(state: QuotaState, route: Route, now: number): Bucket {
    const id = key(route),
      day = quotaDay(now);
    let bucket = state.buckets[id];
    if (!bucket) {
      const unknown = state.buckets[`unresolved-shared:${route.model}`];
      bucket = state.buckets[id] = {
        day,
        used: unknown?.day === day ? unknown.used : 0,
        calls: unknown?.calls.map((call) => ({ ...call })) || [],
        cooldown: unknown?.cooldown || 0,
        failures: 0,
        dailyBlocked: unknown?.dailyBlocked,
      };
    }
    if (bucket.day !== day) {
      bucket.day = day;
      bucket.used = 0;
      bucket.dailyBlocked = undefined;
    }
    if (route.project === "unresolved-shared") {
      const previous = Object.entries(state.buckets)
        .filter(([other]) => other !== id && other.endsWith(`:${route.model}`))
        .map(([, value]) => value);
      bucket.used = Math.max(
        bucket.used,
        previous
          .filter((value) => value.day === day)
          .reduce((total, value) => total + value.used, 0),
      );
      bucket.calls = [
        ...new Map(
          [...previous.flatMap((value) => value.calls), ...bucket.calls].map(
            (call) => [call.id, call],
          ),
        ).values(),
      ];
      bucket.nextAt = Math.max(
        bucket.nextAt || 0,
        ...previous.map((value) => value.nextAt || 0),
      );
      bucket.cooldown = Math.max(
        bucket.cooldown,
        ...previous.map((value) => value.cooldown),
      );
      bucket.disabledUntil = Math.max(
        bucket.disabledUntil || 0,
        ...previous.map((value) => value.disabledUntil || 0),
      );
      if (previous.some((value) => value.dailyBlocked === day))
        bucket.dailyBlocked = day;
    }

    return bucket;
  }
  async enqueue(id: string) {
    const now = this.now();
    await this.store.mutate((state) => {
      this.clean(state, now);
      if (state.queue.length >= this.settings.maxQueue) throw capacity();
      state.queue.push({ id, expires: now + this.settings.queueWaitMs + 1000 });
    });
  }
  async tryReserve(
    id: string,
    routes: Route[],
    tokens: number,
  ): Promise<{ ticket?: Ticket; waitMs: number; unavailable?: boolean }> {
    const now = this.now();
    return this.store.mutate((state) => {
      this.clean(state, now);
      if (!state.queue.some((item) => item.id === id))
        return { waitMs: 0, unavailable: true };
      if (state.queue[0]?.id !== id) return { waitMs: 250 };
      const active = Object.values(state.buckets)
        .flatMap((bucket) => bucket.calls)
        .filter((call) => call.active && call.lease > now);
      if (
        new Set(active.map((call) => call.id)).size >= this.settings.concurrency
      )
        return { waitMs: 250 };
      let wait = Infinity;
      let pacedModel: string | undefined;
      for (const route of routes) {
        if (pacedModel && route.model !== pacedModel) break;
        if ((state.keyBlocks?.[route.key]?.until || 0) > now) continue;
        const limits = this.settings.limits[route.model];
        if (!limits || !limits.rpm || !limits.tpm || !limits.rpd) continue;
        const bucket = this.bucket(state, route, now);
        if (bucket.used >= limits.rpd || bucket.dailyBlocked === quotaDay(now))
          continue;
        if ((bucket.disabledUntil || 0) > now) {
          wait = Math.min(wait, bucket.disabledUntil! - now);
          continue;
        }
        if (bucket.cooldown > now) {
          wait = Math.min(wait, bucket.cooldown - now);
          continue;
        }
        const rpm = Math.max(1, Math.floor(limits.rpm * this.settings.safety));
        const tpm = Math.floor(limits.tpm * this.settings.safety);
        if (tokens > tpm) continue;
        const minute = bucket.calls.filter((call) => call.at > now - 60000);
        const tokenCalls = bucket.calls.filter(
          (call) =>
            call.tokenAt > now - 60000 || (call.active && call.lease > now),
        );
        const usedTokens = tokenCalls.reduce(
          (sum, call) => sum + call.tokens,
          0,
        );
        if (minute.length >= rpm || usedTokens + tokens > tpm) {
          const expires = [
            ...minute.map((call) => call.at + 60001),
            ...tokenCalls.map((call) =>
              Math.max(call.tokenAt + 60001, call.active ? call.lease : 0),
            ),
          ];
          wait = Math.min(wait, Math.max(100, Math.min(...expires) - now));
          continue;
        }
        if (this.settings.smooth && (bucket.nextAt || 0) > now) {
          const spacing = bucket.nextAt! - now;
          wait = Math.min(wait, spacing);
          if (spacing <= this.settings.queueWaitMs) pacedModel = route.model;
          continue;
        }
        bucket.nextAt = now + Math.ceil(60000 / rpm);
        bucket.used++;
        bucket.calls.push({
          id,
          at: now,
          tokenAt: now,
          tokens,
          active: true,
          lease: now + 60000,
        });
        state.queue = state.queue.filter((item) => item.id !== id);
        if (
          state.active &&
          (state.active.project !== route.project ||
            state.active.model !== route.model ||
            state.active.key !== route.key)
        )
          state.events.push({
            at: now,
            project: route.project,
            model: route.model,
            type: "fallback",
            reason: "Selected an available Gemini route",
          });
        const selected: Route = {
          project: route.project,
          model: route.model,
          key: route.key,
        };
        state.active = selected;
        return { ticket: { id, route: selected, tokens }, waitMs: 0 };
      }
      return Number.isFinite(wait)
        ? { waitMs: wait }
        : { waitMs: 0, unavailable: true };
    });
  }
  async acquire(
    routes: Route[],
    tokens: number,
    signal?: AbortSignal,
  ): Promise<Ticket> {
    const id = randomUUID(),
      started = this.now();
    signal?.throwIfAborted();
    await this.enqueue(id);
    try {
      while (true) {
        signal?.throwIfAborted();
        const result = await this.tryReserve(id, routes, tokens);
        if (result.ticket) return result.ticket;
        if (
          result.unavailable ||
          this.now() - started >= this.settings.queueWaitMs
        )
          throw capacity();
        await this.sleep(
          Math.min(
            1000,
            Math.max(50, result.waitMs),
            this.settings.queueWaitMs - (this.now() - started),
          ),
          signal,
        );
      }
    } finally {
      await this.store.mutate((state) => {
        state.queue = state.queue.filter((item) => item.id !== id);
      });
    }
  }
  async finish(ticket: Ticket, actualTokens?: number, failure?: Failure) {
    const now = this.now();
    await this.store.mutate((state) => {
      const bucket = this.bucket(state, ticket.route, now);
      const call = bucket.calls.find((call) => call.id === ticket.id);
      if (call) {
        call.active = false;
        call.tokenAt = now;
        if (Number.isFinite(actualTokens) && actualTokens! >= 0)
          call.tokens = Math.ceil(actualTokens!);
      }
      if (failure && [401, 403].includes(failure.status || 0)) {
        state.keyBlocks ??= {};
        state.keyBlocks[ticket.route.key] = {
          until: now + 3600000,
          reason: "credential_unavailable",
        };
        state.events.push({
          at: now,
          project: ticket.route.project,
          model: ticket.route.model,
          type: "error",
          reason: "credential_unavailable",
        });
      } else if (failure) {
        bucket.failures++;
        const backoff =
          Math.min(60000, 1000 * 2 ** Math.min(bucket.failures, 6)) *
          (0.75 + Math.random() * 0.5);
        bucket.cooldown = now + Math.max(backoff, failure.retryMs || 0);
        bucket.reason = failure.daily
          ? "daily_quota"
          : failure.zero
            ? "zero_quota"
            : failure.status === 429
              ? "rate_limited"
              : failure.status === 404
                ? "model_unavailable"
                : "provider_error";
        if (failure.daily || failure.zero) bucket.dailyBlocked = quotaDay(now);
        if ([401, 403, 404].includes(failure.status || 0))
          bucket.disabledUntil = now + 3600000;
        state.events.push({
          at: now,
          project: ticket.route.project,
          model: ticket.route.model,
          type: failure.status === 429 ? "rate_limit" : "error",
          reason: bucket.reason,
        });
      } else {
        bucket.failures = 0;
        bucket.reason = undefined;
      }
      this.clean(state, now);
    });
  }
  async snapshot(routes: Route[]) {
    const now = this.now();
    return this.store.mutate((state) => {
      this.clean(state, now);
      const unique = [
        ...new Map(routes.map((route) => [key(route), route])).values(),
      ];
      return {
        backend: this.store.kind,
        active: state.active,
        queued: state.queue.length,
        resetAt: new Date(nextQuotaReset(now)).toISOString(),
        day: quotaDay(now),
        events: state.events.slice(-20).reverse(),
        models: unique.map((route) => {
          const limits = this.settings.limits[route.model],
            bucket = this.bucket(state, route, now);
          const rpm = bucket.calls.filter(
            (call) => call.at > now - 60000,
          ).length;
          const tpm = bucket.calls.reduce((sum, call) => sum + call.tokens, 0);
          const hasKey = routes.some(
            (candidate) =>
              candidate.project === route.project &&
              candidate.model === route.model &&
              (state.keyBlocks?.[candidate.key]?.until || 0) <= now,
          );
          const available =
            hasKey &&
            rpm < Math.max(1, Math.floor(limits.rpm * this.settings.safety)) &&
            tpm < Math.floor(limits.tpm * this.settings.safety) &&
            !!(limits.rpm && limits.tpm && limits.rpd) &&
            bucket.used < limits.rpd &&
            bucket.dailyBlocked !== quotaDay(now) &&
            (bucket.disabledUntil || 0) <= now &&
            bucket.cooldown <= now;
          return {
            project: route.project,
            model: route.model,
            limits,
            requestsToday: bucket.used,
            remainingToday:
              bucket.dailyBlocked === quotaDay(now)
                ? 0
                : Math.max(0, limits.rpd - bucket.used),
            rpm,
            tpm,
            targetRpm: Math.max(
              1,
              Math.floor(limits.rpm * this.settings.safety),
            ),
            targetTpm: Math.floor(limits.tpm * this.settings.safety),
            available,
            reason: !hasKey
              ? "credential_unavailable"
              : !limits.rpm || !limits.tpm || !limits.rpd
                ? "disabled_zero_quota"
                : bucket.dailyBlocked === quotaDay(now)
                  ? "daily_quota"
                  : bucket.reason,
            retryAt:
              bucket.cooldown > now
                ? new Date(bucket.cooldown).toISOString()
                : undefined,
          };
        }),
      };
    });
  }
}
