import { z } from "zod";
import { createHash } from "node:crypto";
import { AppError } from "../security";
export const DEFAULT_LIMITS = {
  "gemini-3.1-flash-lite": { rpm: 15, tpm: 250000, rpd: 500 },
  "gemini-3.5-flash-lite": { rpm: 15, tpm: 250000, rpd: 500 },
  "gemini-3.8-flash": { rpm: 5, tpm: 250000, rpd: 20 },
  "gemini-3-flash-preview": { rpm: 5, tpm: 250000, rpd: 20 },
  "gemini-2.5-flash": { rpm: 5, tpm: 250000, rpd: 20 },
  "gemini-2.5-flash-lite": { rpm: 10, tpm: 250000, rpd: 20 },
};
export type ModelLimits = { rpm: number; tpm: number; rpd: number };
export type KeyConfig = {
  secret: string;
  id: string;
  label: string;
  project?: string;
  verified: boolean;
};
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 16);
export const safeId = (value: string) => hash(value);
const list = (v?: string) =>
  (v || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
const limitSchema = z
  .object({
    rpm: z.number().int().min(0),
    tpm: z.number().int().min(0),
    rpd: z.number().int().min(0),
  })
  .strict();
export function managedGeminiSettings(env: Record<string, string | undefined>) {
  const keys: KeyConfig[] = [];
  function add(secret: string | undefined, label: string, project?: string) {
    secret = secret?.trim();
    if (!secret) return;
    if (project && !/^\d{1,30}$/.test(project))
      throw new AppError(
        "Gemini project settings must use canonical numeric Google Cloud project numbers.",
        503,
      );
    const existing = keys.find((key) => key.secret === secret);
    if (existing) {
      if (existing.project && project && existing.project !== project)
        throw new AppError(
          "The same Gemini key has conflicting project mappings.",
          503,
        );
      existing.project ??= project;
      return;
    }
    keys.push({ secret, id: hash(secret), label, project, verified: false });
  }
  add(env.GEMINI_API_KEY_1, "Key 1", env.GEMINI_API_KEY_1_PROJECT?.trim());
  add(env.GEMINI_API_KEY_2, "Key 2", env.GEMINI_API_KEY_2_PROJECT?.trim());
  // Legacy credentials fill the primary slot; they do not silently add a third key.
  if (
    !env.GEMINI_API_KEY_1?.trim() ||
    env.GEMINI_API_KEY_1.trim() === env.GEMINI_API_KEY?.trim()
  ) {
    add(env.GEMINI_API_KEY, "Legacy key", env.GEMINI_API_KEY_PROJECT?.trim());
  }
  list(env.GEMINI_FALLBACK_API_KEYS).forEach((key, i) =>
    add(key, `Backup ${i + 1}`, list(env.GEMINI_FALLBACK_KEY_PROJECTS)[i]),
  );
  if (!keys.length)
    throw new AppError(
      "Configure GEMINI_API_KEY_1 or GEMINI_API_KEY on the server.",
      503,
    );
  if (keys.length > 5)
    throw new AppError("Configure at most five unique Gemini keys.", 503);
  const priority = list(env.GEMINI_KEY_PRIORITY).map(Number);
  if (
    priority.some(
      (index) => !Number.isInteger(index) || index < 1 || index > keys.length,
    ) ||
    new Set(priority).size !== priority.length
  )
    throw new AppError(
      "GEMINI_KEY_PRIORITY must list distinct configured key positions, for example 2,1.",
      503,
    );
  const preferred = priority.map((index) => keys[index - 1]);
  const orderedKeys = [
    ...preferred,
    ...keys.filter((key) => !preferred.includes(key)),
  ];
  let limits: Record<string, ModelLimits> = { ...DEFAULT_LIMITS };
  try {
    if (env.GEMINI_MODEL_LIMITS)
      limits = {
        ...limits,
        ...z
          .record(z.string().regex(/^gemini-[a-z0-9.-]+$/), limitSchema)
          .parse(JSON.parse(env.GEMINI_MODEL_LIMITS)),
      };
  } catch {
    throw new AppError(
      "GEMINI_MODEL_LIMITS must be valid JSON mapping Gemini model IDs to nonnegative rpm, tpm and rpd limits.",
      503,
    );
  }
  const order = list(env.GEMINI_MODEL_PRIORITY);
  const models = [
    ...new Set(order.length ? order : Object.keys(DEFAULT_LIMITS)),
  ];
  if (models.some((model) => !limits[model]))
    throw new AppError(
      "Every model in GEMINI_MODEL_PRIORITY needs configured limits.",
      503,
    );
  function number(name: string, fallback: number, min: number, max: number) {
    const value = env[name] ? Number(env[name]) : fallback;
    if (!Number.isFinite(value) || value < min || value > max)
      throw new AppError(`Invalid ${name} configuration.`, 503);
    return value;
  }
  return {
    keys: orderedKeys,
    models,
    smooth: env.GEMINI_SMOOTH_RPM !== "false",
    limits,
    safety: number("GEMINI_QUOTA_SAFETY", 0.8, 0.1, 1),
    concurrency: Math.floor(number("GEMINI_MAX_CONCURRENT", 2, 1, 20)),
    queueWaitMs: number("GEMINI_QUEUE_WAIT_MS", 25000, 0, 40000),
    maxQueue: Math.floor(number("GEMINI_MAX_QUEUE", 100, 1, 1000)),
    timeoutMs: number("GEMINI_REQUEST_TIMEOUT_MS", 30000, 1000, 45000),
  };
}
export type ManagedSettings = ReturnType<typeof managedGeminiSettings>;
