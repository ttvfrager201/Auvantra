"use client";
import {
  DEFAULT_EMPLOYEE_TOOL_LIMIT,
  MAX_EMPLOYEE_TOOL_LIMIT,
} from "@/lib/employee-limits";
import { useJobNotifications } from "./use-job-notifications";
import { BrandLogo } from "@/components/brand-logo";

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
}: {
  initial: Pick<Snapshot, "agents" | "business" | "viewer" | "geminiEnabled">;
  section: string;
}) {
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
    <div className="app-shell week-two final-dashboard">
      <aside className="sidebar">
        <Link href="/dashboard" className="brand">
          <span className="brand-mark">
            <BrandLogo size={48} />
          </span>
          <span>
            Auvantra<small>AI Employees</small>
          </span>
        </Link>
        <nav aria-label="Main navigation">
          <Link
            href="/dashboard"
            aria-current={section === "overview" ? "page" : undefined}
            className={`nav-link ${section === "overview" ? "selected" : ""}`}
          >
            <House size={18} />
            Dashboard
          </Link>
          <Link
            href="/dashboard/chat"
            className={`nav-link ${section === "chat" ? "selected" : ""}`}
            aria-current={section === "chat" ? "page" : undefined}
          >
            <Bot size={18} />
            Chat with Alex
          </Link>
          <Link
            href="/dashboard/agents"
            aria-current={section === "agents" ? "page" : undefined}
            className={`nav-link ${section === "agents" ? "selected" : ""}`}
          >
            <Users size={18} />
            AI Employees <span className="w-count">{agents.length}</span>
          </Link>
          <Link
            href="/dashboard/integrations"
            aria-current={section === "integrations" ? "page" : undefined}
            className={`nav-link ${section === "integrations" ? "selected" : ""}`}
          >
            <Plug size={18} />
            Integrations
          </Link>
          <Link
            href="/dashboard/workflows"
            className={`nav-link jobs-nav-link ${section === "workflows" ? "selected" : ""}`}
            aria-current={section === "workflows" ? "page" : undefined}
          >
            <Layers3 size={18} />
            Jobs & Workflows
            {completionBadge}
          </Link>
          {owner && (
            <Link
              href="/dashboard/billing"
              className={`nav-link ${section === "billing" ? "selected" : ""}`}
              aria-current={section === "billing" ? "page" : undefined}
            >
              <CreditCard size={18} />
              Billing &amp; usage
            </Link>
          )}
          {owner && (
            <Link
              href="/dashboard/settings"
              aria-current={section === "settings" ? "page" : undefined}
              className={`nav-link ${section === "settings" ? "selected" : ""}`}
            >
              <Settings size={18} />
              Settings
            </Link>
          )}
        </nav>
        <div className="sidebar-bottom">
          <div className="profile">
            <span className="user-avatar">{initial.viewer.name[0]}</span>
            <span>
              <strong>{initial.viewer.name}</strong>
              <small>{owner ? "Workspace owner" : "Workspace member"}</small>
            </span>
            <button
              className="icon-button"
              aria-label="Sign out"
              disabled={pending}
              onClick={() =>
                perform(async () => {
                  await request("auth/logout", {});
                  window.location.href = "/login";
                }, "logout")
              }
            >
              {operation === "logout" ? (
                <Loader2 size={17} className="w-spin" />
              ) : (
                <LogOut size={17} />
              )}
            </button>
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header className={`topbar ${section === "chat" ? "chat-topbar" : ""}`}>
          <div className="w-breadcrumb">
            <strong>
              {section === "workflows"
                ? "Jobs & activity"
                : section === "billing"
                  ? "Billing & usage"
                  : section === "settings"
                    ? "Settings"
                    : section === "integrations"
                      ? "Integrations"
                      : section === "agents"
                        ? "AI Team"
                        : section === "chat"
                          ? "Chat with Alex"
                          : "Dashboard"}
            </strong>
          </div>
          <nav className="w-mobile-nav" aria-label="Workspace pages">
            <Link
              href="/dashboard/chat"
              aria-current={section === "chat" ? "page" : undefined}
            >
              Chat with Alex
            </Link>
            <Link
              href="/dashboard/workflows"
              aria-current={section === "workflows" ? "page" : undefined}
            >
              Jobs
              {completionBadge}
            </Link>
            <Link
              href="/dashboard"
              aria-current={section === "overview" ? "page" : undefined}
            >
              Dashboard
            </Link>
            <Link
              href="/dashboard/agents"
              aria-current={section === "agents" ? "page" : undefined}
            >
              AI Employees
            </Link>
            <Link
              href="/dashboard/integrations"
              aria-current={section === "integrations" ? "page" : undefined}
            >
              Integrations
            </Link>
            {owner && (
              <Link
                href="/dashboard/billing"
                aria-current={section === "billing" ? "page" : undefined}
              >
                Billing &amp; usage
              </Link>
            )}
            {owner && (
              <Link
                href="/dashboard/settings"
                aria-current={section === "settings" ? "page" : undefined}
              >
                Settings
              </Link>
            )}
          </nav>
          <button
            className="icon-button w-mobile-logout"
            aria-label="Sign out"
            disabled={pending}
            onClick={() =>
              perform(async () => {
                await request("auth/logout", {});
                window.location.href = "/login";
              }, "logout")
            }
          >
            <LogOut size={16} />
          </button>
        </header>
        <div
          className={`w-workspace-body ${assistantOpen && section === "agents" ? "has-assistant" : ""}`}
        >
          <main
            key={section}
            className={`main-content ${section === "chat" ? "ac-main-content" : ""}`}
          >
            {section === "agents" && (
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
              <section className="panel w-agents">
                <div className="w-panel-heading">
                  <span className="w-icon">
                    <Users size={18} />
                  </span>
                  <div>
                    <h2>
                      Your employees{" "}
                      <span className="w-count">{agents.length}</span>
                    </h2>
                    <p>
                      Set the direction. Give each employee a clear purpose.
                    </p>
                  </div>
                </div>
                {agents.length ? (
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Agent</th>
                          <th>Role</th>
                          <th>Status</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {agents.map((agent, index) => (
                          <tr
                            key={agent.id}
                            style={{
                              animationDelay: `${Math.min(index, 7) * 35}ms`,
                            }}
                          >
                            <td>
                              <span className="w-agent-name">
                                <span className="w-agent-avatar">
                                  <Bot size={19} />
                                </span>
                                <span>
                                  <strong>{agent.name}</strong>
                                  <small className="employee-purpose">
                                    {agent.role === "Supervisor"
                                      ? "Coordinates your team"
                                      : agent.role === "Sales"
                                        ? "Moves conversations forward"
                                        : "Keeps your calendar moving"}
                                  </small>
                                </span>
                              </span>
                            </td>
                            <td>
                              <details className="employee-profile">
                                <summary>
                                  {agent.role}
                                  <ChevronRight size={13} />
                                </summary>
                                <p>
                                  {agent.instructions ||
                                    "No instructions yet. Ask your workspace owner to define this employee’s role."}
                                </p>
                              </details>
                            </td>
                            <td>
                              <span className={`w-status ${agent.status}`}>
                                <i />
                                {agent.status}
                              </span>
                            </td>
                            <td>
                              {owner && (
                                <>
                                  <button
                                    className="button"
                                    disabled={pending}
                                    onClick={() => {
                                      setEditing(agent);
                                      setShowForm(true);
                                    }}
                                  >
                                    Edit
                                  </button>{" "}
                                  <button
                                    className="button"
                                    disabled={pending}
                                    onClick={() => {
                                      if (
                                        !window.confirm(
                                          `Remove ${agent.name} from your team?`,
                                        )
                                      )
                                        return;
                                      void perform(async () => {
                                        await request(
                                          `agents/${agent.id}`,
                                          {},
                                          "DELETE",
                                        );
                                        const response =
                                          await fetch("/api/agents");
                                        if (!response.ok)
                                          throw new Error(
                                            "Could not refresh employees.",
                                          );
                                        setAgents(await response.json());
                                      });
                                    }}
                                  >
                                    Remove
                                  </button>
                                </>
                              )}{" "}
                              <button
                                className="button"
                                onClick={() => {
                                  setAssistantAgentId(agent.id);
                                  setAssistantOpen(true);
                                }}
                              >
                                Open chat <ArrowUpRight size={13} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="empty">
                    <Bot size={28} />
                    <h2>Create your first agent</h2>
                    <p>Add a name, role, and instructions to get started.</p>
                  </div>
                )}
              </section>
            ) : section === "workflows" ? (
              <Jobs
                agents={agents}
                owner={owner}
                notifications={jobNotifications}
              />
            ) : section === "billing" ? (
              <WorkspaceControls />
            ) : section === "settings" ? (
              owner ? (
                <>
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
      </div>
    </div>
  );
}
