import { afterOccurrence } from "../runtime/ownership";
import { deterministicIntent, enforcePolicy } from "../intent-policy";
import type { ExecutionDiagnostic } from "../execution-diagnostic";
import { randomUUID, createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { mailRecord } from "./mail-policy";
import { migration } from "./migration";
import {
  definitionSchema,
  nextSchedule,
  type Definition,
  type Action,
  type Step,
} from "./schema";
import { AppError } from "../security";
import type { Viewer } from "../types";
export type Run = {
  id: string;
  workflow_id: string;
  version: number;
  org_id: string;
  user_id: string;
  employee_id: string;
  request_key: string;
  status: string;
  cursor: number;
  attempts: number;
  lease_token: string;
  created_at: number;
};
export type Workflow = {
  id: string;
  org_id: string;
  user_id: string;
  employee_id: string;
  name: string;
  status: string;
  version: number;
  next_at: number | null;
  definition: string;
};
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => JSON.stringify(k) + ":" + canonical(v))
      .join(",")}}`;
  return JSON.stringify(value);
}
export const hash = (action: Action) =>
  createHash("sha256").update(canonical(action)).digest("hex");
/** Evidence is approval-bound, but changing its display/position must not permit redispatch. */
export function dispatchHash(action: Action) {
  const {
    sources: _sources,
    recovery: _recovery,
    schemaFingerprint: _schemaFingerprint,
    ...dispatch
  } = action;
  return hash({ ...dispatch, approval: false });
}
export class WorkflowStore {
  constructor(
    public database: DatabaseSync,
    public now = () => Date.now(),
  ) {
    database.exec(migration);
    database.exec(`CREATE TABLE IF NOT EXISTS wf_recovery_failures (
      id INTEGER PRIMARY KEY,run_id TEXT NOT NULL,position INTEGER NOT NULL,
      step TEXT,action TEXT,diagnostic TEXT NOT NULL,error TEXT NOT NULL,created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS wf_recovery_run ON wf_recovery_failures(run_id,id);`);
    const approvals = database
      .prepare("SELECT sql FROM sqlite_master WHERE name='wf_approvals'")
      .get() as { sql: string };
    if (!approvals.sql.includes("'cancelled'"))
      this.atomic(() => {
        const current = database
          .prepare("SELECT sql FROM sqlite_master WHERE name='wf_approvals'")
          .get() as { sql: string };
        if (current.sql.includes("'cancelled'")) return;
        database.exec(
          current.sql
            .replace("wf_approvals", "wf_approvals_next")
            .replace("'consumed'", "'consumed','cancelled'"),
        );
        database.exec(
          "INSERT INTO wf_approvals_next SELECT * FROM wf_approvals; DROP TABLE wf_approvals; ALTER TABLE wf_approvals_next RENAME TO wf_approvals;",
        );
      });
  }
  atomic<T>(fn: () => T): T {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.database.exec("COMMIT");
      return value;
    } catch (e) {
      this.database.exec("ROLLBACK");
      throw e;
    }
  }
  audit(
    user: Pick<Viewer, "orgId" | "id">,
    action: string,
    workflowId?: string,
    runId?: string,
  ) {
    this.database
      .prepare(
        "INSERT INTO wf_audit(org_id,actor_id,workflow_id,run_id,action,created_at) VALUES(?,?,?,?,?,?)",
      )
      .run(
        user.orgId,
        user.id,
        workflowId || null,
        runId || null,
        action,
        this.now(),
      );
  }
  list(user: Viewer) {
    return this.database
      .prepare(
        "SELECT w.*,v.definition FROM wf_definitions w JOIN wf_versions v ON v.workflow_id=w.id AND v.version=w.version WHERE w.org_id=? AND w.user_id=? ORDER BY w.updated_at DESC",
      )
      .all(user.orgId, user.id) as Workflow[];
  }
  get(user: Viewer, id: string) {
    const workflow = this.list(user).find((w) => w.id === id);
    if (!workflow) throw new AppError("Workflow not found.", 404);
    return workflow;
  }
  save(user: Viewer, input: unknown, id?: string) {
    const definition = definitionSchema.parse(input);
    const policy = deterministicIntent(JSON.stringify(definition));
    if (policy) enforcePolicy(policy);
    if (user.role !== "owner")
      throw new AppError("Only workspace owners can manage workflows.", 403);
    return this.atomic(() => {
      const old = id ? this.get(user, id) : undefined;
      if (old?.status === "active")
        throw new AppError("Pause before editing.", 409);
      id = old?.id || randomUUID();
      const version = (old?.version || 0) + 1;
      if (!old)
        this.database
          .prepare(
            "INSERT INTO wf_definitions VALUES(?,?,?,?,?,'draft',?,NULL,?,?)",
          )
          .run(
            id,
            user.orgId,
            user.id,
            definition.employeeId,
            definition.name,
            version,
            this.now(),
            this.now(),
          );
      else
        this.database
          .prepare(
            "UPDATE wf_definitions SET name=?,employee_id=?,version=?,status='draft',next_at=NULL,updated_at=? WHERE id=?",
          )
          .run(definition.name, definition.employeeId, version, this.now(), id);
      this.database
        .prepare("INSERT INTO wf_versions VALUES(?,?,?,?)")
        .run(id, version, JSON.stringify(definition), this.now());
      if (definition.approvalMode === "automatic") {
        this.database
          .prepare("INSERT INTO wf_authorizations VALUES(?,?,?,?)")
          .run(id, version, user.id, this.now());
        this.audit(user, "authorization.confirmed", id);
      }
      this.audit(user, "workflow.saved", id);
      return { id, version };
    });
  }
  state(user: Viewer, id: string, status: "active" | "paused") {
    return this.atomic(() => {
      const w = this.get(user, id);
      const d = definitionSchema.parse(JSON.parse(w.definition));
      if (
        status === "active" &&
        d.trigger === "event" &&
        !this.database
          .prepare(
            "SELECT 1 FROM wf_triggers WHERE workflow_id=? AND instance_id NOT LIKE 'pending:%'",
          )
          .get(id)
      )
        throw new AppError(
          "Register a Composio event trigger before activation.",
          409,
        );
      this.database
        .prepare(
          "UPDATE wf_definitions SET status=?,next_at=?,updated_at=? WHERE id=?",
        )
        .run(
          status,
          status === "active" && d.trigger === "scheduled"
            ? nextSchedule(d.schedule!, this.now())
            : null,
          this.now(),
          id,
        );
      this.audit(user, "workflow." + status, id);
      this.database
        .prepare("INSERT INTO wf_notifications VALUES(?,?,?,?,?,?,?,NULL)")
        .run(
          randomUUID(),
          user.orgId,
          user.id,
          null,
          status === "paused" ? "workflow_paused" : "workflow_resumed",
          status === "paused" ? "Workflow paused." : "Workflow active.",
          this.now(),
        );
    });
  }
  enqueue(user: Viewer, id: string, key: string) {
    return this.atomic(() => this.enqueueInside(this.get(user, id), key));
  }
  private enqueueInside(w: Workflow, key: string) {
    const policy = deterministicIntent(w.definition);
    if (policy) enforcePolicy(policy);
    if (w.status !== "active")
      throw new AppError("Activate this workflow before running it.", 409);
    const id = randomUUID();
    this.database
      .prepare(
        "INSERT OR IGNORE INTO wf_runs(id,workflow_id,version,org_id,user_id,employee_id,status,request_key,available_at,created_at) VALUES(?,?,?,?,?,?,'queued',?,?,?)",
      )
      .run(
        id,
        w.id,
        w.version,
        w.org_id,
        w.user_id,
        w.employee_id,
        key,
        this.now(),
        this.now(),
      );
    return this.database
      .prepare("SELECT * FROM wf_runs WHERE workflow_id=? AND request_key=?")
      .get(w.id, key) as Run;
  }
  dueSchedules() {
    return this.database
      .prepare(
        "SELECT w.*,v.definition FROM wf_definitions w JOIN wf_versions v ON v.workflow_id=w.id AND v.version=w.version WHERE status='active' AND next_at<=? LIMIT 100",
      )
      .all(this.now()) as Workflow[];
  }
  schedule(eligible?: Map<string, boolean>) {
    this.atomic(() => {
      for (const w of this.dueSchedules()) {
        const occurrence = w.id + "/" + w.next_at;
        if (eligible && !eligible.has(occurrence)) continue;
        const policy = deterministicIntent(w.definition);
        if (policy && policy.category === "BLOCKED") {
          this.database
            .prepare(
              "UPDATE wf_definitions SET status='paused',next_at=NULL WHERE id=? AND org_id=?",
            )
            .run(w.id, w.org_id);
          continue;
        }
        const pending = this.database
          .prepare(
            "SELECT 1 FROM wf_runs WHERE workflow_id=? AND status IN ('queued','running','waiting_approval') LIMIT 1",
          )
          .get(w.id);
        if (!pending && (!eligible || eligible.get(occurrence)))
          this.enqueueInside(w, "schedule:" + w.next_at);
        const d = definitionSchema.parse(JSON.parse(w.definition));
        this.database
          .prepare("UPDATE wf_definitions SET next_at=? WHERE id=?")
          .run(
            afterOccurrence(d.schedule!, Number(w.next_at), this.now()),
            w.id,
          );
      }
    });
  }
  event(
    id: string,
    instance: string,
    account: string,
    providerUser: string,
    payload: unknown = {},
  ) {
    return this.atomic(() => {
      if (
        this.database
          .prepare("SELECT 1 FROM wf_events WHERE event_id=?")
          .get(id)
      )
        return { duplicate: true };
      const rows = this.database
        .prepare(
          "SELECT w.*,v.definition FROM wf_triggers t JOIN wf_definitions w ON w.id=t.workflow_id JOIN wf_versions v ON v.workflow_id=w.id AND v.version=w.version WHERE t.instance_id=? AND t.account_id=? AND t.provider_user_id=? AND w.status='active'",
        )
        .all(instance, account, providerUser) as Workflow[];
      for (const w of rows) {
        const run = this.enqueueInside(w, "event:" + id);
        this.database
          .prepare("INSERT OR IGNORE INTO wf_inputs VALUES(?,?)")
          .run(run.id, JSON.stringify(payload));
      }
      this.database
        .prepare("INSERT INTO wf_events VALUES(?,?)")
        .run(id, this.now());
      return { duplicate: false, queued: rows.length };
    });
  }
  definition(run: Run): Definition {
    const row = this.database
      .prepare(
        "SELECT definition FROM wf_versions WHERE workflow_id=? AND version=?",
      )
      .get(run.workflow_id, run.version) as { definition: string };
    return definitionSchema.parse(JSON.parse(row.definition));
  }
  notify(run: Run, kind: string, message: string) {
    this.database
      .prepare("INSERT INTO wf_notifications VALUES(?,?,?,?,?,?,?,NULL)")
      .run(
        randomUUID(),
        run.org_id,
        run.user_id,
        run.id,
        kind,
        message,
        this.now(),
      );
  }
  heartbeat(id = "worker") {
    this.database
      .prepare(
        "INSERT INTO wf_worker_health VALUES(?,?) ON CONFLICT(id) DO UPDATE SET heartbeat_at=excluded.heartbeat_at",
      )
      .run(id, this.now());
  }
  health() {
    const row = this.database
      .prepare("SELECT MAX(heartbeat_at) AS last FROM wf_worker_health")
      .get() as { last: number | null };
    const available = row.last !== null && this.now() - row.last < 300000;
    return {
      available,
      lastHeartbeat: row.last,
      error: available
        ? null
        : "Workflow worker unavailable. Start or restart npm run workflows:worker on the web host with the same AGENTOS_DATA_DIR and worker credentials. Queued work is saved.",
    };
  }
  agentState(r: Run) {
    this.database
      .prepare("INSERT OR IGNORE INTO wf_agent_state(run_id) VALUES(?)")
      .run(r.id);
    return this.database
      .prepare("SELECT * FROM wf_agent_state WHERE run_id=?")
      .get(r.id) as {
      model_calls: number;
      tool_calls: number;
      runtime_ms: number;
      summary: string | null;
    };
  }
  charge(r: Run, kind: "model_calls" | "tool_calls" | "runtime_ms", count = 1) {
    this.agentState(r);
    const limit = this.definition(r).limits;
    const max =
      kind === "model_calls"
        ? limit.modelCalls
        : kind === "tool_calls"
          ? limit.toolCalls
          : limit.runtimeMs;
    const result = this.database
      .prepare(
        `UPDATE wf_agent_state SET ${kind}=${kind}+? WHERE run_id=? AND ${kind}+?<=?`,
      )
      .run(count, r.id, count, max);
    if (!result.changes)
      throw new AppError(
        "Execution budget reached. Review the partial results and narrow the objective.",
        422,
      );
  }
  plannedStep(r: Run): Step | undefined {
    const row = this.database
      .prepare("SELECT step FROM wf_agent_steps WHERE run_id=? AND position=?")
      .get(r.id, r.cursor) as { step: string } | undefined;
    return row ? JSON.parse(row.step) : undefined;
  }
  plan(r: Run, step: Step, explanation: string) {
    if (!this.live(r))
      throw new AppError("Execution lease is no longer active.", 409);
    this.database
      .prepare("INSERT INTO wf_agent_steps VALUES(?,?,?,?)")
      .run(r.id, r.cursor, JSON.stringify(step), explanation);
  }
  summarize(r: Run, summary: string) {
    this.agentState(r);
    this.database
      .prepare("UPDATE wf_agent_state SET summary=? WHERE run_id=?")
      .run(summary, r.id);
  }
  claim(): Run | undefined {
    return this.atomic(() => {
      // An interrupted external write is never dispatched again, even after a restart.
      const stale = this.database
        .prepare(
          "SELECT r.* FROM wf_runs r WHERE r.status='running' AND r.lease_until<?",
        )
        .all(this.now()) as Run[];
      for (const r of stale) {
        const s = this.step(r);
        const uncertain =
          s?.status === "dispatched" && JSON.parse(s.action!).write;
        if (uncertain) {
          this.finish(
            r,
            "failed",
            "External write outcome is unknown. Inspect the provider before creating another run.",
          );
        } else
          this.database
            .prepare(
              "UPDATE wf_runs SET status='queued',lease_token=NULL,lease_until=NULL WHERE id=?",
            )
            .run(r.id);
      }
      const expired = this.database
        .prepare(
          "SELECT r.* FROM wf_runs r JOIN wf_approvals a ON a.run_id=r.id AND a.position=r.cursor WHERE r.status='waiting_approval' AND a.status='pending' AND a.expires_at<=?",
        )
        .all(this.now()) as Run[];
      for (const r of expired) {
        this.database
          .prepare(
            "UPDATE wf_approvals SET status='expired' WHERE run_id=? AND position=?",
          )
          .run(r.id, r.cursor);
        this.finish(r, "failed", "Approval expired.");
      }
      const row = this.database
        .prepare(
          "SELECT r.* FROM wf_runs r JOIN wf_definitions w ON w.id=r.workflow_id WHERE r.status='queued' AND r.available_at<=? AND w.status='active' ORDER BY r.available_at LIMIT 1",
        )
        .get(this.now()) as Run | undefined;
      if (!row) return;
      const token = randomUUID();
      this.database
        .prepare(
          "UPDATE wf_runs SET status='running',lease_until=?,lease_token=? WHERE id=?",
        )
        .run(this.now() + 120000, token, row.id);
      return { ...row, status: "running", lease_token: token };
    });
  }
  live(r: Run) {
    return !!this.database
      .prepare(
        "SELECT 1 FROM wf_runs r JOIN wf_definitions w ON w.id=r.workflow_id WHERE r.id=? AND r.status='running' AND r.lease_token=? AND r.lease_until>? AND w.status='active'",
      )
      .get(r.id, r.lease_token, this.now());
  }
  renew(r: Run) {
    if (!this.live(r)) throw new AppError("Execution lease expired.", 409);
    this.database
      .prepare("UPDATE wf_runs SET lease_until=? WHERE id=? AND lease_token=?")
      .run(this.now() + 120000, r.id, r.lease_token);
  }
  step(r: Run) {
    return this.database
      .prepare("SELECT * FROM wf_step_runs WHERE run_id=? AND position=?")
      .get(r.id, r.cursor) as
      | { status: string; action: string | null; output: string | null }
      | undefined;
  }
  memory(r: Run) {
    return this.database
      .prepare(
        "SELECT s.summary FROM wf_agent_state s JOIN wf_runs r ON r.id=s.run_id WHERE r.workflow_id=? AND r.status='completed' AND s.summary IS NOT NULL ORDER BY r.finished_at DESC LIMIT 5",
      )
      .all(r.workflow_id);
  }
  processed(r: Run) {
    return this.database
      .prepare(
        "SELECT account_id,record_id FROM wf_processed_records WHERE workflow_id=? ORDER BY created_at DESC LIMIT 1000",
      )
      .all(r.workflow_id);
  }
  input(r: Run) {
    const row = this.database
      .prepare("SELECT payload FROM wf_inputs WHERE run_id=?")
      .get(r.id) as { payload: string } | undefined;
    return row ? JSON.parse(row.payload) : undefined;
  }
  outputs(r: Run) {
    return this.database
      .prepare(
        "SELECT position,action,output FROM wf_step_runs WHERE run_id=? AND status='completed' ORDER BY position",
      )
      .all(r.id)
      .map((s) => ({
        position: Number(s.position),
        status: "completed" as const,
        action: s.action ? JSON.parse(String(s.action)) : undefined,
        output: JSON.parse(String(s.output || "null")),
      }));
  }
  prepare(r: Run, employee: string, a: Action) {
    this.audit(
      { orgId: r.org_id, id: r.user_id },
      `step.${r.cursor}.prepared`,
      r.workflow_id,
      r.id,
    );
    this.database
      .prepare(
        "INSERT INTO wf_step_runs VALUES(?,?,?,'prepared',?,NULL,?) ON CONFLICT(run_id,position) DO UPDATE SET status='prepared',action=excluded.action,updated_at=excluded.updated_at",
      )
      .run(r.id, r.cursor, employee, JSON.stringify(a), this.now());
  }
  approval(r: Run, a: Action) {
    return this.atomic(() => {
      const existing = this.database
        .prepare("SELECT * FROM wf_approvals WHERE run_id=? AND position=?")
        .get(r.id, r.cursor) as
        { status: string; action_hash: string; expires_at: number } | undefined;
      if (
        existing?.status === "approved" &&
        existing.action_hash === hash(a) &&
        existing.expires_at > this.now()
      )
        return true;
      if (existing) throw new AppError("Approval invalid or expired.", 409);
      this.database
        .prepare(
          "INSERT INTO wf_approvals VALUES(?,?,?,?,?,?,'pending',?,NULL,NULL)",
        )
        .run(
          randomUUID(),
          r.id,
          r.cursor,
          r.org_id,
          r.user_id,
          hash(a),
          this.now() + 86400000,
        );
      this.database
        .prepare(
          "UPDATE wf_runs SET status='waiting_approval',lease_token=NULL,lease_until=NULL WHERE id=?",
        )
        .run(r.id);
      this.notify(
        r,
        "approval_required",
        "Review the exact tool action before this workflow can continue.",
      );
      return false;
    });
  }
  decide(user: Viewer, id: string, approve: boolean) {
    if (user.role !== "owner")
      throw new AppError("Only owners can approve workflow actions.", 403);
    return this.atomic(() => {
      const a = this.database
        .prepare(
          "SELECT * FROM wf_approvals WHERE id=? AND org_id=? AND user_id=?",
        )
        .get(id, user.orgId, user.id) as
        | {
            run_id: string;
            position: number;
            status: string;
            expires_at: number;
            action_hash: string;
          }
        | undefined;
      if (!a) throw new AppError("Approval not found.", 404);
      const r = this.database
        .prepare("SELECT * FROM wf_runs WHERE id=?")
        .get(a.run_id) as Run;
      if (
        a.status !== "pending" ||
        r.status !== "waiting_approval" ||
        a.expires_at <= this.now()
      )
        throw new AppError(
          "Approval is no longer pending or has expired.",
          409,
        );
      const action = this.step(r)?.action;
      if (!action || hash(JSON.parse(action)) !== a.action_hash)
        throw new AppError("The approved action changed.", 409);
      this.database
        .prepare(
          "UPDATE wf_approvals SET status=?,reviewed_at=?,reviewer_id=? WHERE id=?",
        )
        .run(approve ? "approved" : "rejected", this.now(), user.id, id);
      if (approve)
        this.database
          .prepare(
            "UPDATE wf_runs SET status='queued',available_at=? WHERE id=?",
          )
          .run(this.now(), r.id);
      else {
        this.finish(r, "cancelled", "Approval rejected.");
        this.notify(
          r,
          "approval_rejected",
          "The proposed action was rejected and was not executed.",
        );
      }
      this.audit(
        user,
        approve ? "approval.approved" : "approval.rejected",
        r.workflow_id,
        r.id,
      );
    });
  }
  dispatch(r: Run, a: Action) {
    this.atomic(() => {
      if (!this.live(r))
        throw new AppError(
          "Run is paused, cancelled, or its lease expired.",
          409,
        );
      if (a.approval) {
        const result = this.database
          .prepare(
            "UPDATE wf_approvals SET status='consumed' WHERE run_id=? AND position=? AND status='approved' AND action_hash=? AND expires_at>?",
          )
          .run(r.id, r.cursor, hash(a), this.now());
        if (!result.changes)
          throw new AppError("A fresh approval is required.", 409);
      }
      if (a.write) {
        // Stable exact-action fingerprint also deduplicates scheduled/event reruns.
        const record = mailRecord(a);
        if (record) {
          const seen = this.database
            .prepare(
              "SELECT 1 FROM wf_processed_records WHERE workflow_id=? AND account_id=? AND record_id=?",
            )
            .get(r.workflow_id, a.accountId, record);
          if (seen)
            throw new AppError(
              "This message was already processed. No duplicate response was sent.",
              409,
            );
          this.database
            .prepare("INSERT INTO wf_processed_records VALUES(?,?,?,?,?)")
            .run(r.workflow_id, a.accountId, record, r.id, this.now());
        }
        const fingerprint = dispatchHash(a);
        const previous = this.database
          .prepare(
            "SELECT 1 FROM wf_processed_actions WHERE workflow_id=? AND action_hash=?",
          )
          .get(r.workflow_id, fingerprint);
        if (previous)
          throw new AppError(
            "This exact external action was already dispatched. Inspect the previous result before changing the request.",
            409,
          );
        this.database
          .prepare("INSERT INTO wf_processed_actions VALUES(?,?,?,?)")
          .run(r.workflow_id, fingerprint, r.id, this.now());
      }
      this.database
        .prepare(
          "UPDATE wf_step_runs SET status='dispatched',updated_at=? WHERE run_id=? AND position=?",
        )
        .run(this.now(), r.id, r.cursor);
      this.audit(
        { orgId: r.org_id, id: r.user_id },
        `step.${r.cursor}.dispatched:${hash(a)}`,
        r.workflow_id,
        r.id,
      );
    });
  }
  complete(r: Run, output: unknown, skipped = false) {
    this.atomic(() => {
      // Preserve the receipt even if cancellation occurred while the provider was responding.
      const employee = (
        this.plannedStep(r) || this.definition(r).steps[r.cursor]
      ).employeeId;
      this.database
        .prepare(
          "INSERT INTO wf_step_runs VALUES(?,?,?,?,NULL,?,?) ON CONFLICT(run_id,position) DO UPDATE SET status=excluded.status,output=excluded.output,updated_at=excluded.updated_at",
        )
        .run(
          r.id,
          r.cursor,
          employee,
          skipped ? "skipped" : "completed",
          JSON.stringify(output),
          this.now(),
        );
      this.audit(
        { orgId: r.org_id, id: r.user_id },
        `step.${r.cursor}.${skipped ? "skipped" : "completed"}`,
        r.workflow_id,
        r.id,
      );
      if (!this.live(r)) return;
      this.database
        .prepare(
          "UPDATE wf_runs SET cursor=cursor+1,attempts=0,status='queued',lease_token=NULL,lease_until=NULL,available_at=? WHERE id=?",
        )
        .run(this.now(), r.id);
    });
  }
  finish(r: Run, status: string, error: string | null = null) {
    this.audit(
      { orgId: r.org_id, id: r.user_id },
      `run.${status}`,
      r.workflow_id,
      r.id,
    );
    this.database
      .prepare(
        "UPDATE wf_runs SET status=?,error=?,finished_at=?,lease_token=NULL,lease_until=NULL WHERE id=?",
      )
      .run(status, error, this.now(), r.id);
    this.notify(
      r,
      status,
      error ||
        "Workflow completed. Tool results are available in execution history.",
    );
  }
  failures(r: Run) {
    return this.database
      .prepare(
        "SELECT position,step,action,diagnostic,error FROM wf_recovery_failures WHERE run_id=? ORDER BY id",
      )
      .all(r.id)
      .map((row) => ({
        position: Number(row.position),
        status: "failed",
        step: row.step ? JSON.parse(String(row.step)) : undefined,
        action: row.action ? JSON.parse(String(row.action)) : undefined,
        output: { diagnostic: JSON.parse(String(row.diagnostic)) },
        error: String(row.error),
      }));
  }
  repair(r: Run, diagnostic: ExecutionDiagnostic, message: string) {
    return this.atomic(() => {
      if (!this.live(r)) return false;
      const saved = this.step(r);
      // Never retire a reservation for an external effect.
      if (saved?.status === "dispatched" && JSON.parse(saved.action!).write)
        return false;
      const step = this.plannedStep(r);
      this.database
        .prepare(
          "INSERT INTO wf_recovery_failures(run_id,position,step,action,diagnostic,error,created_at) VALUES(?,?,?,?,?,?,?)",
        )
        .run(
          r.id,
          r.cursor,
          step ? JSON.stringify(step) : null,
          saved?.action || null,
          JSON.stringify(diagnostic),
          message,
          this.now(),
        );
      this.database
        .prepare("DELETE FROM wf_agent_steps WHERE run_id=? AND position=?")
        .run(r.id, r.cursor);
      this.database
        .prepare("DELETE FROM wf_step_runs WHERE run_id=? AND position=?")
        .run(r.id, r.cursor);
      this.database
        .prepare("DELETE FROM wf_approvals WHERE run_id=? AND position=?")
        .run(r.id, r.cursor);
      this.database
        .prepare(
          "UPDATE wf_runs SET status='queued',attempts=attempts+1,available_at=?,lease_token=NULL,lease_until=NULL,error=? WHERE id=?",
        )
        .run(this.now(), message, r.id);
      this.notify(
        r,
        "repairing",
        "Alex is trying another authorized approach. Saved results are retained.",
      );
      return true;
    });
  }
  fail(
    r: Run,
    retry: boolean,
    message: string,
    pause = false,
    retryAfterMs = 0,
  ) {
    this.atomic(() => {
      if (!this.live(r)) return;
      if (retry && r.attempts < this.definition(r).retries) {
        this.database
          .prepare(
            "UPDATE wf_runs SET status='queued',attempts=attempts+1,available_at=?,lease_token=NULL,lease_until=NULL,error=? WHERE id=?",
          )
          .run(
            this.now() +
              Math.max(Math.min(300000, 30000 * 2 ** r.attempts), retryAfterMs),
            message,
            r.id,
          );
        this.notify(
          r,
          /quota|model/i.test(message)
            ? "model_quota_unavailable"
            : "temporarily_unavailable",
          message,
        );
      } else this.finish(r, "failed", message);
      if (pause) {
        if (/account/i.test(message))
          this.notify(r, "connected_account_expired", message);
        this.database
          .prepare(
            "UPDATE wf_definitions SET status='paused',next_at=NULL WHERE id=?",
          )
          .run(r.workflow_id);
        this.notify(
          r,
          "permissions_required",
          "Workflow paused. Restore employee permissions and connected accounts before resuming.",
        );
      }
    });
  }
  cancel(user: Viewer, id: string) {
    this.atomic(() => {
      const r = this.database
        .prepare("SELECT * FROM wf_runs WHERE id=? AND org_id=? AND user_id=?")
        .get(id, user.orgId, user.id) as Run | undefined;
      if (!r) throw new AppError("Run not found.", 404);
      if (!["completed", "failed", "cancelled"].includes(r.status)) {
        this.database
          .prepare(
            "UPDATE wf_approvals SET status='cancelled' WHERE run_id=? AND status IN ('pending','approved')",
          )
          .run(r.id);
        this.finish(
          r,
          "cancelled",
          "Cancelled by user. Already dispatched actions may still finish.",
        );
        this.audit(user, "run.cancelled", r.workflow_id, id);
      }
    });
  }
  snapshot(user: Viewer, historyDays?: number) {
    const cutoff =
      historyDays === undefined ? 0 : this.now() - historyDays * 86400000;
    const q = (table: string) =>
      this.database
        .prepare(
          `SELECT * FROM ${table} WHERE org_id=? AND user_id=? AND (created_at>=? ${table === "wf_runs" ? "OR status NOT IN ('completed','failed','cancelled')" : ""}) ORDER BY created_at DESC LIMIT 200`,
        )
        .all(user.orgId, user.id, cutoff);
    const runs = q("wf_runs");
    return {
      worker: this.health(),
      agentSteps: this.database
        .prepare(
          "SELECT s.* FROM wf_agent_steps s JOIN wf_runs r ON r.id=s.run_id WHERE r.org_id=? AND r.user_id=? AND (r.created_at>=? OR r.status NOT IN ('completed','failed','cancelled')) ORDER BY r.created_at DESC,s.position LIMIT 1000",
        )
        .all(user.orgId, user.id, cutoff),
      summaries: this.database
        .prepare(
          "SELECT s.run_id,s.summary FROM wf_agent_state s JOIN wf_runs r ON r.id=s.run_id WHERE r.org_id=? AND r.user_id=? AND s.summary IS NOT NULL AND (r.created_at>=? OR r.status NOT IN ('completed','failed','cancelled')) ORDER BY r.created_at DESC LIMIT 200",
        )
        .all(user.orgId, user.id, cutoff),
      workflows: this.list(user),
      runs,
      approvals: this.database
        .prepare(
          "SELECT a.*,s.action FROM wf_approvals a LEFT JOIN wf_step_runs s ON s.run_id=a.run_id AND s.position=a.position WHERE a.org_id=? AND a.user_id=? ORDER BY a.expires_at DESC LIMIT 200",
        )
        .all(user.orgId, user.id),
      notifications: q("wf_notifications"),
      audit: this.database
        .prepare(
          "SELECT * FROM wf_audit WHERE org_id=? AND actor_id=? AND created_at>=? ORDER BY created_at DESC LIMIT 200",
        )
        .all(user.orgId, user.id, cutoff),
      steps: this.database
        .prepare(
          "SELECT s.* FROM wf_step_runs s JOIN wf_runs r ON r.id=s.run_id WHERE r.org_id=? AND r.user_id=? AND (r.created_at>=? OR r.status NOT IN ('completed','failed','cancelled')) ORDER BY r.created_at DESC,s.position LIMIT 1000",
        )
        .all(user.orgId, user.id, cutoff),
    };
  }
}
