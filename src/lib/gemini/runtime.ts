import "server-only";
import { GoogleGenAI } from "@google/genai";
import { db } from "../db";
import { AppError } from "../security";
import { managedGeminiSettings } from "./config";
import { groupKeyProjects, resolveKeyProjects } from "./projects";
import { SqliteQuotaStore, RedisQuotaStore } from "./store";
import { GeminiScheduler } from "./scheduler";
import type { ManagedRoute } from "./router";
export async function geminiRuntime() {
  const settings = managedGeminiSettings(process.env);
  const keys = await resolveKeyProjects(
    settings.keys,
    process.env.GEMINI_PROJECT_LOOKUP_ACCESS_TOKEN,
  );
  const projects = groupKeyProjects(keys);
  const backend =
    process.env.GEMINI_LIMITER_BACKEND ||
    (process.env.GEMINI_REDIS_REST_URL ? "redis" : "sqlite");
  if (backend !== "sqlite" && backend !== "redis")
    throw new AppError("GEMINI_LIMITER_BACKEND must be sqlite or redis.", 503);
  if (
    backend !== "redis" &&
    (process.env.GEMINI_DEPLOYMENT_MODE === "distributed" ||
      process.env.VERCEL ||
      process.env.AWS_LAMBDA_FUNCTION_NAME)
  )
    throw new AppError(
      "Distributed Gemini scheduling requires the shared Redis limiter.",
      503,
    );
  if (
    backend === "redis" &&
    (!process.env.GEMINI_REDIS_REST_URL || !process.env.GEMINI_REDIS_REST_TOKEN)
  )
    throw new AppError(
      "Configure the shared Gemini Redis REST URL and token.",
      503,
    );
  const store =
    backend === "redis"
      ? new RedisQuotaStore(
          process.env.GEMINI_REDIS_REST_URL!,
          process.env.GEMINI_REDIS_REST_TOKEN!,
          process.env.GEMINI_REDIS_NAMESPACE || "agentos:gemini:quota:v1",
        )
      : new SqliteQuotaStore(db());
  const scheduler = new GeminiScheduler(store, settings);
  const clients = new Map(
    keys.map((key) => [
      key.id,
      new GoogleGenAI({
        apiKey: key.secret,
        vertexai: false,
        httpOptions: { retryOptions: { attempts: 1 } },
      }),
    ]),
  );
  const routes: ManagedRoute[] = settings.models.flatMap((model) =>
    projects.flatMap((project) =>
      project.keys.map((key) => ({
        model,
        project: project.id,
        key: key.id,
        client: clients.get(key.id)!,
      })),
    ),
  );
  return { settings, projects, scheduler, routes };
}
