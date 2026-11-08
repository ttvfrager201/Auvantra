"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  acknowledgeJobNotifications,
  parseReadJobNotifications,
  unreadJobNotifications,
  type CompletedJobNotification,
  type ReadJobNotifications,
} from "@/lib/job-notifications";

export function useJobNotifications(
  userId: string,
  orgId: string,
  enabled: boolean,
) {
  const key = `auvantra:completed-jobs:${orgId}:${userId}`;
  const [jobs, setJobs] = useState<CompletedJobNotification[]>([]);
  const [read, setRead] = useState<ReadJobNotifications>({});
  const readRef = useRef<ReadJobNotifications>({});
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let loading = false;
    const controller = new AbortController();
    const restore = () => {
      try {
        readRef.current = parseReadJobNotifications(localStorage.getItem(key));
      } catch {
        readRef.current = {};
      }
      setRead(readRef.current);
    };
    restore();
    const refresh = async () => {
      if (loading || document.visibilityState !== "visible") return;
      loading = true;
      try {
        const response = await fetch("/api/jobs/notifications", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) return;
        const result = await response.json();
        if (!disposed && Array.isArray(result.jobs)) setJobs(result.jobs);
      } catch {
        /* Preserve the last known count during connection loss. */
      } finally {
        loading = false;
      }
    };
    const syncStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) restore();
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15000);
    const onVisible = () => void refresh();
    window.addEventListener("storage", syncStorage);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      disposed = true;
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("storage", syncStorage);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [key, enabled]);
  const markRead = useCallback(
    (completed: CompletedJobNotification[]) => {
      let stored: ReadJobNotifications = {};
      try {
        stored = parseReadJobNotifications(localStorage.getItem(key));
      } catch {}
      const combined = acknowledgeJobNotifications(
        stored,
        Object.entries(readRef.current).map(([id, updated_at]) => ({
          id,
          updated_at,
        })),
      );
      const bounded = acknowledgeJobNotifications(combined, completed);
      readRef.current = bounded;
      setRead(bounded);
      try {
        localStorage.setItem(key, JSON.stringify(bounded));
      } catch {}
    },
    [key],
  );
  const unread = useMemo(
    () => unreadJobNotifications(jobs, read),
    [jobs, read],
  );
  const markAllRead = useCallback(() => markRead(jobs), [jobs, markRead]);
  return { unread, markRead, markAllRead };
}
