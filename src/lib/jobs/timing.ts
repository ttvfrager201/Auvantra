export type TimingSuggestion = {
  timing: "daily" | "weekly" | "interval" | "event";
  minutes?: number;
  hour?: number;
  minute?: number;
  weekday?: number;
  description: string;
};
/** Interpret common unambiguous phrases without spending model quota. The UI
 * always confirms a suggestion before it changes the execution schedule. */
export function suggestTiming(objective: string): TimingSuggestion | undefined {
  const text = objective.toLowerCase();
  const interval = /every\s+(\d+)\s+(minutes?|hours?)\b/.exec(text);
  if (interval) {
    const minutes =
      Number(interval[1]) * (interval[2].startsWith("hour") ? 60 : 1);
    if (minutes >= 5 && minutes <= 525600)
      return {
        timing: "interval",
        minutes,
        description: `Every ${minutes} minutes`,
      };
  }
  if (
    /every time|whenever|when (?:(?:a|an|the|new)\s+){0,3}(customer|email|message|inquiry|order).{0,40}(arriv|receiv|submit|creat)/.test(
      text,
    )
  )
    return {
      timing: "event",
      description: "Run when the connected app reports the matching event",
    };
  if (/every weekdays?\b/.test(text)) return;
  const weekly =
    /weekly|every (week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)/.test(
      text,
    );
  if (!weekly && !/daily|every (morning|afternoon|evening|day)/.test(text))
    return;
  const time = /\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/.exec(text);
  const minute = Number(time?.[2] || 0);
  if (minute > 59) return;
  let hour = /evening/.test(text) ? 18 : /afternoon/.test(text) ? 14 : 9;
  if (time) {
    const value = Number(time[1]);
    if (time[3] ? value < 1 || value > 12 : value > 23) return;
    hour = time[3] ? (value % 12) + (time[3] === "pm" ? 12 : 0) : value;
  }
  const days = [
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
  ];
  const weekday = days.findIndex((day) => text.includes(day));
  if (weekly && weekday < 0)
    return {
      timing: "weekly",
      hour,
      minute,
      weekday: 1,
      description: `Every Monday at ${hour}:${String(minute).padStart(2, "0")} in your timezone`,
    };
  return {
    timing: weekly ? "weekly" : "daily",
    hour,
    minute,
    ...(weekly ? { weekday } : {}),
    description: weekly
      ? `Every ${days[weekday]} at ${hour}:${String(minute).padStart(2, "0")} in your timezone`
      : `Every day at ${hour}:${String(minute).padStart(2, "0")} in your timezone`,
  };
}

export function recurringTimingIntent(objective: string) {
  return /\b(daily|weekly|monthly|whenever|every (morning|afternoon|evening|day|week|weekday|month|hour|\d+ (minutes?|hours?)|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/i.test(
    objective,
  );
}
