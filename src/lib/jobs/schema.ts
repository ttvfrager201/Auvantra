import { z } from "zod";
import { definitionSchema, type Action, type Step } from "../workflows/schema";
import type { SavedObservation } from "../workflows/receipts";
export const jobInput = z
  .object({
    objective: z.string().trim().min(10).max(4000),
    employeeId: z.uuid(),
    mode: z.enum(["review", "autopilot"]).default("review"),
    confirmation: z.boolean().default(false),
    scopes: definitionSchema.shape.authorization
      .unwrap()
      .shape.scopes.element.array()
      .max(20)
      .default([]),
    timing: z
      .enum(["once", "daily", "weekly", "interval", "event"])
      .default("once"),
    minutes: z.number().int().min(5).max(525600).default(60),
    timezone: z.string().default("UTC"),
    hour: z.number().int().min(0).max(23).default(9),
    minute: z.number().int().min(0).max(59).default(0),
    weekday: z.number().int().min(0).max(6).default(1),
    event: z
      .object({ slug: z.string().max(150), accountId: z.string().max(150) })
      .optional(),
    limits: definitionSchema.shape.limits,
    key: z.uuid(),
  })
  .superRefine((v, c) => {
    if (v.mode === "autopilot" && (!v.confirmation || !v.scopes.length))
      c.addIssue({
        code: "custom",
        message: "Confirm an explicit Autopilot scope before Start.",
      });
    try {
      new Intl.DateTimeFormat("en", { timeZone: v.timezone });
    } catch {
      c.addIssue({ code: "custom", message: "Choose a valid timezone." });
    }
  });
export type JobInput = z.infer<typeof jobInput>;
export type Job = {
  job_version?: number;
  approved_limits?: {
    steps?: number;
    toolCalls?: number;
    externalActions?: number;
  };
  id: string;
  organization_id: string;
  user_id: string;
  employee_id: string;
  objective: string;
  mode: "review" | "autopilot";
  status: string;
  definition: z.infer<typeof definitionSchema>;
  state: {
    outcome?:
      | "completed"
      | "partially_completed"
      | "waiting_reconnection"
      | "unsupported"
      | "blocked"
      | "uncertain";
    archivedAt?: string;
    planned?: Step;
    pending?: Action;
    approvedHash?: string;
    pendingHash?: string;
    approvalExpires?: string;
  };
  cursor: number;
  model_calls: number;
  tool_calls: number;
  external_actions: number;
  runtime_ms: number;
  attempts: number;
  lease_token: string | null;
  available_at: string;
  created_at: string;
  updated_at: string;
  error: string | null;
  parent_id: string | null;
  schedule: Record<string, unknown> | null;
  next_at: string | null;
  event_instance: string | null;
  event_account: string | null;
  input: unknown;
};
export type JobStep = SavedObservation & {
  dispatch_token?: string | null;
  position: number;
  status: string;
  step?: Step;
  error?: string;
};
export type JobEvent = {
  id: number;
  job_id: string;
  kind: string;
  message: string;
  created_at: string;
};
export interface JobRepository {
  supportsNativeBatch?(): Promise<boolean>;
  approvalScope?(
    job: Job,
  ): Promise<import("./scoped-approval").JobApprovalScope | null>;
  scopeAllows?(job: Job, action: Action): Promise<boolean>;
  claim(): Promise<Job | null>;
  mutate(
    job: Job,
    operation: string,
    payload?: Record<string, unknown>,
  ): Promise<Job>;
  history(job: Job): Promise<JobStep[]>;
}
