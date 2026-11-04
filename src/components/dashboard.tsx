"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  Bot,
  Settings,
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

import { AgentChat } from "./agent-chat";
import { Jobs } from "./jobs";
import { WorkspaceControls } from "./workspace-controls";
import { AIUsage } from "./ai-usage";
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
        toolLimit: editing?.toolLimit || 4,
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
    <div className="app-shell week-two">
      <aside className="sidebar">
        <Link href="/dashboard" className="brand">
          <span className="brand-mark">
            <Layers3 size={23} />
          </span>
          AgentOS
        </Link>
        <div className="workspace-switch">
          <span className="workspace-letter">{initial.business.name[0]}</span>
          <span>
            <strong>{initial.business.name}</strong>
            <small>Workspace</small>
          </span>
        </div>
        <span className="w-nav-caption">WORKSPACE</span>
        <nav aria-label="Main navigation">
          <Link
            href="/dashboard"
            aria-current={section === "overview" ? "page" : undefined}
            className={`nav-link ${section === "overview" ? "selected" : ""}`}
          >
            <Bot size={18} />
            Ask Alex
          </Link>
          <Link
            href="/dashboard/agents"
            aria-current={section === "agents" ? "page" : undefined}
            className={`nav-link ${section === "agents" ? "selected" : ""}`}
          >
            <Users size={18} />
            AI Team <span className="w-count">{agents.length}</span>
          </Link>
          <Link
            href="/dashboard/integrations"
            aria-current={section === "integrations" ? "page" : undefined}
            className={`nav-link ${section === "integrations" ? "selected" : ""}`}
          >
            <Plug size={18} />
            Connected Apps
          </Link>
          <Link
            href="/dashboard/workflows"
            className={`nav-link ${section === "workflows" ? "selected" : ""}`}
            aria-current={section === "workflows" ? "page" : undefined}
          >
            <Layers3 size={18} />
            Activity
          </Link>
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
          <div className="w-sidebar-note">
            <ShieldCheck size={16} />
            <div>
              <strong>Your workspace, private.</strong>
              <p>Agents and settings belong to your organization.</p>
            </div>
          </div>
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
        <header className="topbar">
          <div className="w-breadcrumb">
            <span>Workspace</span>
            <ChevronRight size={13} />
            <strong>
              {section === "workflows"
                ? "AI Jobs"
                : section === "settings"
                  ? "Settings"
                  : section === "integrations"
                    ? "Integrations"
                    : section === "agents"
                      ? "Agents"
                      : "Agent chat"}
            </strong>
          </div>
          <nav className="w-mobile-nav" aria-label="Workspace pages">
            <Link
              href="/dashboard/workflows"
              aria-current={section === "workflows" ? "page" : undefined}
            >
              Activity
            </Link>
            <Link
              href="/dashboard"
              aria-current={section === "overview" ? "page" : undefined}
            >
              Ask Alex
            </Link>
            <Link
              href="/dashboard/agents"
              aria-current={section === "agents" ? "page" : undefined}
            >
              AI Team
            </Link>
            <Link
              href="/dashboard/integrations"
              aria-current={section === "integrations" ? "page" : undefined}
            >
              Connected Apps
            </Link>
            {owner && (
              <Link
                href="/dashboard/settings"
                aria-current={section === "settings" ? "page" : undefined}
              >
                Settings
              </Link>
            )}
          </nav>
          <span
            className={`w-provider ${initial.geminiEnabled ? "is-live" : ""}`}
          >
            <span />
            {initial.geminiEnabled ? "Gemini enabled" : "Template mode"}
          </span>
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
            className={`main-content ${section === "overview" ? "ac-main-content" : ""}`}
          >
            {section === "agents" && (
              <div className="page-heading">
                <div>
                  <span className="w-eyebrow">YOUR AI WORKSPACE</span>
                  <h1>{section === "agents" ? "Your agents" : "Agent chat"}</h1>
                  <p>
                    {section === "agents"
                      ? "Create agents and give them clear instructions."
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
                    Create agent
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
                  <h2>{editing ? "Edit agent" : "Create agent"}</h2>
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
                      All agents{" "}
                      <span className="w-count">{agents.length}</span>
                    </h2>
                    <p>Your team, ready when you are.</p>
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
                                <strong>{agent.name}</strong>
                              </span>
                            </td>
                            <td>{agent.role}</td>
                            <td>
                              <span className={`w-status ${agent.status}`}>
                                <i />
                                {agent.status}
                              </span>
                            </td>
                            <td>
                              {owner && (
                                <button
                                  className="button"
                                  disabled={pending}
                                  onClick={() => {
                                    setEditing(agent);
                                    setShowForm(true);
                                  }}
                                >
                                  Edit
                                </button>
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
              <Jobs agents={agents} owner={owner} />
            ) : section === "settings" ? (
              owner ? (
                <>
                  <WorkspaceControls />
                  <AIUsage />
                </>
              ) : (
                <p>AI Usage is available to workspace owners.</p>
              )
            ) : section === "integrations" ? (
              <Integrations />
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
              aria-label="AgentOS AI assistant"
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
