"use client";
import {
  DEFAULT_EMPLOYEE_TOOL_LIMIT,
  MAX_EMPLOYEE_TOOL_LIMIT,
} from "@/lib/employee-limits";
import { useJobNotifications } from "./use-job-notifications";
import { WorkspaceFrame } from "./workspace-frame";
import { EmployeeDirectory } from "./employee-directory";
import { Workflows } from "./workflows";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  Bot,
  House,
  Settings,
  CreditCard,
  Plug,
  Layers3,
  LogOut,
  Plus,
  Users,
  Sparkles,
  ChevronRight,
  ShieldCheck,
  Loader2,
  ArrowUpRight,
} from "lucide-react";
import type { Agent, Snapshot } from "@/lib/types";

import { DashboardOverview } from "./dashboard-overview";
import { AgentChat } from "./agent-chat";
import { Jobs } from "./jobs";
import { WorkspaceControls } from "./workspace-controls";
import { BusinessSettings } from "./business-settings";
import { Integrations } from "./integrations";

export function Dashboard({
  initial,
  section,
  employeeId,
}: {
  initial: Pick<Snapshot, "agents" | "business" | "viewer" | "geminiEnabled">;
  section: string;
  employeeId?: string;
}) {
  const [workView, setWorkView] = useState("jobs");
  const [automationsVisited, setAutomationsVisited] = useState(false);
  const [agents, setAgents] = useState(initial.agents);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantAgentId, setAssistantAgentId] = useState("");
  const [editing, setEditing] = useState<Agent | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [operation, setOperation] = useState<"save" | "logout" | null>(null);
  const pending = operation !== null;
  const [error, setError] = useState("");
  const owner = initial.viewer.role === "owner";
  const jobNotifications = useJobNotifications(
    initial.viewer.id,
    initial.viewer.orgId,
    owner,
  );
  const completionBadge =
    jobNotifications.unread.length > 0 ? (
      <span
        className="job-completion-badge"
        role="status"
        aria-label={`${jobNotifications.unread.length} unread completed ${jobNotifications.unread.length === 1 ? "job" : "jobs"}`}
      >
        {jobNotifications.unread.length > 99
          ? "99+"
          : jobNotifications.unread.length}
      </span>
    ) : null;

  const assistantPanel = useRef<HTMLElement>(null);
  const assistantLauncher = useRef<HTMLButtonElement>(null);
  function closeAssistant() {
    setAssistantOpen(false);
    requestAnimationFrame(() => assistantLauncher.current?.focus());
  }
  useEffect(() => {
    if (!assistantOpen) return;
    assistantPanel.current?.querySelector("textarea")?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") closeAssistant();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [assistantOpen]);

  async function request(path: string, body: unknown, method = "POST") {
    const response = await fetch(`/api/${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok)
      throw new Error(data.error || "Request failed. Please try again.");
    return data;
  }
  async function perform(
    action: () => Promise<void>,
    kind: "save" | "logout" = "save",
  ) {
    if (pending) return;
    setOperation(kind);
    setError("");
    try {
      await action();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Request failed.");
    } finally {
      setOperation(null);
    }
  }
  async function saveAgent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    await perform(async () => {
      const body = {
        name: fields.get("name"),
        role: fields.get("role"),
        instructions: fields.get("instructions"),
        status: fields.get("status"),
        toolLimit: Number(
          fields.get("toolLimit") || DEFAULT_EMPLOYEE_TOOL_LIMIT,
        ),
      };
      await request(
        editing ? `agents/${editing.id}` : "agents",
        body,
        editing ? "PATCH" : "POST",
      );
      const response = await fetch("/api/agents");
      if (!response.ok)
        throw new Error("Could not refresh agents. Reload the page.");
      setAgents(await response.json());
      setShowForm(false);
    });
  }
  return (
    <WorkspaceFrame
      viewer={initial.viewer}
      business={initial.business.name}
      section={section}
      busy={pending}
      badge={completionBadge}
      onLogout={() =>
        void perform(async () => {
          await request("auth/logout", {});
          window.location.href = "/login";
        }, "logout")
      }
    >
      <div
        className={`w-workspace-body ${assistantOpen && section === "agents" ? "has-assistant" : ""}`}
      >
        <main
          id="workspace-main"
          key={section}
          className={`main-content ${section === "chat" ? "ac-main-content" : ""}`}
        >
          {section === "agents" && !employeeId && (
            <div className="page-heading">
              <div>
                <h1>{section === "agents" ? "Your AI team" : "Alex"}</h1>
                <p>
                  {section === "agents"
                    ? "A small team. Clear roles. Work that moves forward."
                    : "Try an inquiry and inspect the structured response."}
                </p>
              </div>
              {owner && (
                <button
                  className="button primary"
                  disabled={pending}
                  onClick={() => {
                    setEditing(null);
                    setShowForm(true);
                  }}
                >
                  <Plus size={17} />
                  Add employee
                </button>
              )}
            </div>
          )}
          {error && (
            <div className="info-strip" role="alert">
              {error}
            </div>
          )}
          <section
            className="panel w-editor"
            hidden={!showForm}
            inert={!showForm}
          >
            <div className="w-panel-heading">
              <span className="w-icon">
                <Bot size={18} />
              </span>
              <div>
                <h2>{editing ? "Edit agent" : "Add employee"}</h2>
                <p>A clear purpose. A little direction. Ready to help.</p>
              </div>
            </div>
            <form onSubmit={saveAgent} key={editing?.id || "new"}>
              <fieldset disabled={pending} className="w-fieldset">
                <label>
                  Name
                  <input
                    name="name"
                    required
                    maxLength={60}
                    defaultValue={editing?.name}
                  />
                </label>
                <label>
                  Role
                  <select
                    name="role"
                    defaultValue={editing?.role || "Supervisor"}
                  >
                    <option>Supervisor</option>
                    <option>Sales</option>
                    <option>Booking</option>
                    <option>Customer Support</option>
                    <option>Marketing</option>
                    <option>Research</option>
                    <option>Operations</option>
                    <option>Finance</option>
                    <option>Custom</option>
                  </select>
                </label>
                <label>
                  Instructions
                  <textarea
                    name="instructions"
                    rows={4}
                    required
                    minLength={10}
                    maxLength={3000}
                    defaultValue={editing?.instructions}
                    placeholder="Describe what this agent should help with and how it should respond."
                  />
                </label>
                <label>
                  App calls per job
                  <input
                    name="toolLimit"
                    type="number"
                    min={1}
                    max={MAX_EMPLOYEE_TOOL_LIMIT}
                    required
                    defaultValue={
                      editing?.toolLimit ?? DEFAULT_EMPLOYEE_TOOL_LIMIT
                    }
                  />
                  <small>
                    Searches, reads, and changes share this bounded allowance.
                    Saved results are reused when possible.
                  </small>
                </label>
                <label>
                  Status
                  <select
                    name="status"
                    defaultValue={editing?.status || "active"}
                  >
                    <option value="active">Active</option>
                    <option value="paused">Paused</option>
                  </select>
                </label>
                <div className="form-footer">
                  <button
                    type="button"
                    className="button"
                    disabled={pending}
                    onClick={() => setShowForm(false)}
                  >
                    Cancel
                  </button>
                  <button className="button primary" disabled={pending}>
                    {operation === "save" && (
                      <Loader2 size={15} className="w-spin" />
                    )}
                    {operation === "save" ? "Saving…" : "Save agent"}
                  </button>
                </div>
              </fieldset>
            </form>
          </section>
          {section === "agents" ? (
            <EmployeeDirectory
              agents={agents}
              employeeId={employeeId}
              owner={owner}
              pending={pending}
              geminiEnabled={initial.geminiEnabled}
              onEdit={(agent) => {
                setEditing(agent);
                setShowForm(true);
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
              onCreate={() => {
                setEditing(null);
                setShowForm(true);
              }}
              onRemove={(agent) => {
                if (!window.confirm(`Remove ${agent.name} from your team?`))
                  return;
                void perform(async () => {
                  await request(`agents/${agent.id}`, {}, "DELETE");
                  const response = await fetch("/api/agents");
                  if (!response.ok)
                    throw new Error("Could not refresh employees.");
                  setAgents(await response.json());
                });
              }}
            />
          ) : section === "workflows" ? (
            <>
              <div className="ao-work-tabs" role="group" aria-label="Work view">
                <button
                  aria-pressed={workView === "jobs"}
                  onClick={() => setWorkView("jobs")}
                >
                  Jobs & approvals
                </button>
                <button
                  aria-pressed={workView === "workflows"}
                  onClick={() => {
                    setAutomationsVisited(true);
                    setWorkView("workflows");
                  }}
                >
                  Automations
                </button>
              </div>
              {automationsVisited && (
                <div hidden={workView !== "workflows"}>
                  <Workflows agents={agents} owner={owner} />
                </div>
              )}
              <div hidden={workView !== "jobs"}>
                <Jobs
                  agents={agents}
                  owner={owner}
                  notifications={jobNotifications}
                />
              </div>
            </>
          ) : section === "billing" ? (
            <WorkspaceControls />
          ) : section === "settings" ? (
            owner ? (
              <>
                <div className="ao-page-intro">
                  <h1>Workspace settings</h1>
                  <p>The context your employees use to do their best work.</p>
                </div>
                <BusinessSettings business={initial.business} />
                <a className="button" href="/dashboard/billing">
                  Billing &amp; usage
                </a>
              </>
            ) : (
              <p>Settings are available to workspace owners.</p>
            )
          ) : section === "integrations" ? (
            <Integrations />
          ) : section === "overview" ? (
            <DashboardOverview
              name={initial.viewer.name}
              onboardingKey={`${initial.viewer.orgId}:${initial.viewer.id}`}
              agents={agents}
              owner={owner}
              onChat={(draft) => {
                sessionStorage.setItem("alex-dashboard-draft", draft);
                window.location.href = "/dashboard/chat";
              }}
              onCreate={() => {
                setEditing(null);
                setShowForm(true);
              }}
            />
          ) : (
            <AgentChat
              agents={agents}
              geminiEnabled={initial.geminiEnabled}
              onCreate={
                owner
                  ? () => {
                      setEditing(null);
                      setShowForm(true);
                    }
                  : undefined
              }
            />
          )}
        </main>
        {section === "agents" && (
          <aside
            ref={assistantPanel}
            id="workspace-assistant"
            className="agent-assistant"
            hidden={!assistantOpen}
            inert={!assistantOpen}
            aria-label="Auvantra AI assistant"
          >
            <AgentChat
              compact
              agentId={assistantAgentId}
              onAgentChange={setAssistantAgentId}
              agents={agents}
              geminiEnabled={initial.geminiEnabled}
              onClose={closeAssistant}
              onCreate={
                owner
                  ? () => {
                      setEditing(null);
                      setShowForm(true);
                    }
                  : undefined
              }
            />
          </aside>
        )}
      </div>
      {section === "agents" && !assistantOpen && (
        <button
          ref={assistantLauncher}
          aria-controls="workspace-assistant"
          className="ac-launcher"
          aria-label="Open assistant"
          aria-expanded={false}
          onClick={() => setAssistantOpen(true)}
        >
          <Sparkles size={17} />
          <span>Ask AI</span>
        </button>
      )}
    </WorkspaceFrame>
  );
}
