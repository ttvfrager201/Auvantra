import { bindModelScope } from "@/lib/model-context";
import {
  DEFAULT_EMPLOYEE_TOOL_LIMIT,
  MAX_EMPLOYEE_TOOL_LIMIT,
} from "@/lib/employee-limits";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  AppError,
  login,
  logout,
  rateLimit,
  requireViewer,
  signup,
  sendMagicLink,
  setupWorkspace,
} from "@/lib/auth";
import { readWorkspace } from "@/lib/db";
import { workspaceEntitlement } from "@/lib/billing";
import { workerDatabase } from "@/lib/workflows/services";
import { loadWorkspace } from "@/lib/workspace";
import { createClient } from "@/lib/supabase/server";
import {
  createAgent,
  updateAgent,
  archiveAgent,
  demoPlan,
} from "@/lib/supabase/agents";
import {
  audit,
  decide,
  draftReply,
  enqueue,
  event,
  limits,
  mutate,
  planTask,
  taskSchema,
  usage,
} from "@/lib/workflow";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const agentSchema = z.object({
  name: z.string().trim().min(1).max(60),
  role: z.enum(["Supervisor", "Sales", "Booking"]),
  instructions: z.string().trim().min(10).max(3000),
  status: z.enum(["active", "paused"]).default("active"),
  toolLimit: z
    .number()
    .int()
    .min(1)
    .max(MAX_EMPLOYEE_TOOL_LIMIT)
    .default(DEFAULT_EMPLOYEE_TOOL_LIMIT),
});
const businessSchema = z.object({
  name: z.string().trim().min(2).max(100),
  services: z.string().trim().min(5).max(3000),
  hours: z.string().trim().min(3).max(300),
  pricing: z.string().trim().min(3).max(2000),
  duration: z.number().int().min(15).max(480),
  timezone: z
    .string()
    .max(80)
    .refine((v) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: v });
        return true;
      } catch {
        return false;
      }
    }, "Choose a valid IANA time zone (for example America/New_York)."),
});
async function readJson(req: NextRequest): Promise<unknown> {
  if (!req.headers.get("content-type")?.startsWith("application/json"))
    throw new AppError("Send an application/json body.", 415);
  const reader = req.body?.getReader();
  if (!reader) throw new AppError("JSON body required.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 40000) {
      await reader.cancel();
      throw new AppError("Request is too large.", 413);
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new AppError("Invalid JSON request.");
  }
}
async function handle(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> },
) {
  try {
    const path = (await context.params).path.join("/");
    const method = req.method;
    if (method !== "GET") {
      const origin = req.headers.get("origin");
      // Browsers provide an unforgeable Fetch Metadata header for same-origin
      // requests, including when a reverse proxy rewrites the internal URL.
      const sameOriginBrowser =
        req.headers.get("sec-fetch-site") === "same-origin";
      const allowedOrigins = new Set([new URL(req.url).origin]);
      if (process.env.APP_URL)
        allowedOrigins.add(new URL(process.env.APP_URL).origin);
      if (!origin || (!sameOriginBrowser && !allowedOrigins.has(origin)))
        throw new AppError("Request origin is not allowed.", 403);
      if (Number(req.headers.get("content-length") || 0) > 40000)
        throw new AppError("Request is too large.", 413);
    }
    const body = method === "GET" ? {} : await readJson(req);
    if (path === "auth/signup" && method === "POST") {
      const data = z
        .object({
          name: z.string().trim().min(2).max(80),
          email: z
            .email()
            .max(254)
            .transform((s) => s.toLowerCase()),
          password: z.string().min(12).max(128),
          business: z.string().trim().min(2).max(100),
        })
        .parse(body);
      rateLimit("signup:global", 30, 3600000);
      rateLimit("auth:" + data.email, 10, 900000);
      const result = await signup(
        data.name,
        data.email,
        data.password,
        data.business,
        new URL(process.env.APP_URL || req.url).origin,
      );
      return NextResponse.json({ ok: true, ...result });
    }
    if (path === "auth/login" && method === "POST") {
      const data = z
        .object({
          email: z
            .email()
            .max(254)
            .transform((s) => s.toLowerCase()),
          password: z.string().min(1).max(128),
        })
        .parse(body);
      rateLimit("login:global", 200, 900000);
      rateLimit("auth:" + data.email, 10, 900000);
      await login(data.email, data.password);
      return NextResponse.json({ ok: true });
    }
    if (path === "auth/magic-link" && method === "POST") {
      const { email } = z
        .object({
          email: z
            .string()
            .trim()
            .max(254)
            .pipe(z.email())
            .transform((s) => s.toLowerCase()),
        })
        .parse(body);
      rateLimit("magic-link:global", 30, 3600000);
      rateLimit("magic-link:" + email, 3, 900000);
      await sendMagicLink(
        email,
        new URL(process.env.APP_URL || req.url).origin,
      );
      return NextResponse.json({ ok: true });
    }
    if (path === "auth/logout" && method === "POST") {
      await logout();
      return NextResponse.json({ ok: true });
    }
    if (path === "auth/workspace" && method === "POST") {
      const { business } = z
        .object({ business: z.string().trim().min(2).max(100) })
        .parse(body);
      await setupWorkspace(business);
      return NextResponse.json({ ok: true });
    }
    const user = await requireViewer();
    bindModelScope(user);
    await loadWorkspace(user);
    if (method !== "GET") rateLimit("mutate:" + user.id, 60);
    if (path === "workspace" && method === "GET") {
      const w = readWorkspace(user.orgId);
      return NextResponse.json({
        ...w,
        viewer: user,
        mode: "demo",
        geminiEnabled: process.env.ENABLE_GEMINI === "true",
        limits: limits[w.plan],
        usage: usage(w),
      });
    }
    if (path === "integrations" && method === "GET")
      return NextResponse.json(readWorkspace(user.orgId).integrations);
    if (path === "agents" && method === "GET")
      return NextResponse.json(readWorkspace(user.orgId).agents);
    if (path === "agents" && method === "POST") {
      await requireViewer(true);
      const entitlement = await workspaceEntitlement(workerDatabase(), user);
      const activeEmployees = readWorkspace(user.orgId).agents.filter(
        (a) => a.status === "active",
      ).length;
      if (activeEmployees >= entitlement.employees)
        throw new AppError(
          `Your ${entitlement.plan} plan allows ${entitlement.employees} active AI employees. Upgrade or pause an employee to continue.`,
          429,
        );
      const data = agentSchema.parse(body);
      const agent = await createAgent(await createClient(), user.orgId, data);
      await loadWorkspace(user);
      mutate(user, (w) => audit(w, "Employee created: " + agent.name, user));
      return NextResponse.json(agent, { status: 201 });
    }
    const chatMatch = path.match(/^agents\/([^/]+)\/chat$/);
    if (chatMatch && method === "POST") {
      throw new AppError(
        "Use /api/chat with a conversation and request ID.",
        410,
      );
    }
    const agentMatch = path.match(/^agents\/([^/]+)(\/test)?$/);
    if (agentMatch && method === "PATCH" && !agentMatch[2]) {
      await requireViewer(true);
      const data = agentSchema.partial().parse(body);
      if (data.status === "active") {
        const entitlement = await workspaceEntitlement(workerDatabase(), user);
        const current = readWorkspace(user.orgId).agents.find(
          (a) => a.id === agentMatch[1],
        );
        const activeCount = readWorkspace(user.orgId).agents.filter(
          (a) => a.status === "active",
        ).length;
        if (
          current?.status !== "active" &&
          activeCount >= entitlement.employees
        )
          throw new AppError(
            `Your ${entitlement.plan} plan allows ${entitlement.employees} active AI employees. Pause another employee or upgrade to continue.`,
            429,
          );
      }
      const agent = await updateAgent(
        await createClient(),
        user.orgId,
        agentMatch[1],
        data,
      );
      await loadWorkspace(user);
      mutate(user, (w) => audit(w, "Employee updated: " + agent.name, user));
      return NextResponse.json({ ok: true });
    }
    if (agentMatch && !agentMatch[2] && method === "GET") {
      const agent = readWorkspace(user.orgId).agents.find(
        (a) => a.id === agentMatch[1],
      );
      if (!agent) throw new AppError("Employee not found.", 404);
      return NextResponse.json(agent);
    }
    if (agentMatch && !agentMatch[2] && method === "DELETE") {
      await requireViewer(true);
      if (
        readWorkspace(user.orgId).tasks.some(
          (t) =>
            t.agentId === agentMatch[1] &&
            !["COMPLETED", "FAILED", "REJECTED", "CANCELLED"].includes(
              t.status,
            ),
        )
      )
        throw new AppError(
          "Finish or cancel this employee’s open tasks before archiving.",
          409,
        );
      await archiveAgent(await createClient(), user.orgId, agentMatch[1]);
      await loadWorkspace(user);
      mutate(user, (w) =>
        audit(w, "Employee archived: " + agentMatch[1], user),
      );
      return NextResponse.json({ ok: true });
    }
    if (agentMatch && method === "POST" && agentMatch[2]) {
      rateLimit("chat:" + user.id, 5);
      const { input } = z
        .object({ input: z.string().trim().min(10).max(3000) })
        .parse(body);
      const w = readWorkspace(user.orgId);
      const a = w.agents.find((a) => a.id === agentMatch[1]);
      if (!a) throw new AppError("Employee not found.", 404);
      if (a.status === "paused")
        throw new AppError("Resume this employee to test it.");
      const result = await draftReply(input, w, a.instructions);
      mutate(user, (state) => audit(state, "Sandbox test: " + a.id, user));
      return NextResponse.json(result);
    }
    if (path === "tasks" && method === "POST") {
      const input = taskSchema.parse(body);
      const result = enqueue(user, input);
      if (!result.existing)
        await planTask(user, result.task.id, input.appointment);
      return NextResponse.json(
        readWorkspace(user.orgId).tasks.find((t) => t.id === result.task.id),
        { status: result.existing ? 200 : 201 },
      );
    }
    const taskMatch = path.match(/^tasks\/([^/]+)(\/(retry|cancel))?$/);
    if (taskMatch && method === "GET") {
      const task = readWorkspace(user.orgId).tasks.find(
        (t) => t.id === taskMatch[1],
      );
      if (!task) throw new AppError("Task not found.", 404);
      return NextResponse.json(task);
    }
    if (taskMatch && method === "POST") {
      const operation = taskMatch[3];
      if (!["retry", "cancel"].includes(operation))
        throw new AppError("Route not found.", 404);
      let appointment: string | undefined;
      mutate(user, (w) => {
        const t = w.tasks.find((t) => t.id === taskMatch[1]);
        if (!t) throw new AppError("Task not found.", 404);
        if (operation === "cancel") {
          if (
            !["QUEUED", "PLANNING", "WAITING_APPROVAL", "FAILED"].includes(
              t.status,
            )
          )
            throw new AppError("This task cannot be cancelled.", 409);
          if (t.approvalId) {
            const a = w.approvals.find((a) => a.id === t.approvalId);
            if (a && a.status === "pending") a.status = "rejected";
          }
          t.status = "CANCELLED";
          t.events.push(
            event("CANCELLED", "Task cancelled by a workspace member."),
          );
        } else {
          if (
            t.status !== "FAILED" &&
            !(
              ["QUEUED", "PLANNING"].includes(t.status) &&
              Date.now() - new Date(t.events.at(-1)!.at).getTime() > 120000
            )
          )
            throw new AppError(
              "Only failed tasks or queued/planning runs stalled for 2 minutes can be retried.",
              409,
            );
          if (t.attempt >= 3)
            throw new AppError(
              "Maximum 3 attempts reached. Create a new task.",
            );
          if (
            !w.agents.some((a) => a.id === t.agentId && a.status === "active")
          )
            throw new AppError("Resume the assigned employee before retrying.");
          if (t.approvalId) {
            const a = w.approvals.find((a) => a.id === t.approvalId);
            if (a && a.status === "pending") a.status = "expired";
          }
          t.attempt++;
          t.status = "QUEUED";
          t.error = undefined;
          t.approvalId = undefined;
          t.events.push(
            event(
              "QUEUED",
              "Retry requested. Previous approval cannot execute.",
            ),
          );
          appointment = t.appointment;
        }
        audit(w, "Task " + operation + ": " + t.id, user);
      });
      if (operation === "retry")
        await planTask(user, taskMatch[1], appointment);
      return NextResponse.json({ ok: true });
    }
    const approvalMatch = path.match(/^approvals\/([^/]+)\/decision$/);
    if (approvalMatch && method === "POST") {
      const input = z
        .object({
          decision: z.enum(["approve", "reject"]),
          hash: z.string().length(64),
        })
        .parse(body);
      return NextResponse.json(
        decide(user, approvalMatch[1], input.decision, input.hash),
      );
    }
    if (path === "knowledge" && method === "PUT") {
      await requireViewer(true);
      const data = businessSchema.parse(body);
      mutate(user, (w) => {
        w.business = data;
        audit(w, "Business knowledge updated", user);
      });
      return NextResponse.json({ ok: true });
    }
    if (path === "integrations" && method === "POST") {
      await requireViewer(true);
      const input = z
        .object({
          provider: z.enum(["gmail", "calendar"]),
          connect: z.boolean(),
        })
        .parse(body);
      mutate(user, (w) => {
        const i = w.integrations.find((i) => i.provider === input.provider)!;
        i.status = input.connect ? "connected" : "disconnected";
        i.account = input.connect ? user.email : "";
        audit(
          w,
          "Demo " +
            input.provider +
            " " +
            (input.connect ? "connected" : "disconnected"),
          user,
        );
      });
      return NextResponse.json({ ok: true });
    }
    if (path === "billing/demo-plan" && method === "POST") {
      await requireViewer(true);
      const { plan } = z
        .object({ plan: z.enum(["free", "starter", "growth"]) })
        .parse(body);
      await demoPlan(await createClient(), user.orgId, plan);
      mutate(user, (w) => {
        if (w.agents.length > limits[plan].agents)
          throw new AppError(
            "This plan has fewer employee slots than your workspace currently uses.",
            409,
          );
        w.plan = plan;
        audit(w, "Demo plan changed: " + plan, user);
      });
      return NextResponse.json({ ok: true });
    }
    throw new AppError("Route not found.", 404);
  } catch (error) {
    if (error instanceof z.ZodError)
      return NextResponse.json(
        {
          error: error.issues
            .map((i) => i.path.join(".") + ": " + i.message)
            .join("; "),
        },
        { status: 400 },
      );
    if (error instanceof AppError)
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    console.error(
      "AgentOS request failed:",
      error instanceof Error ? error.name : "UnknownError",
    );
    return NextResponse.json(
      { error: "Something went wrong. Please try again." },
      { status: 500 },
    );
  }
}
export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;

export const DELETE = handle;
