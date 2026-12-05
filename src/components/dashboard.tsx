"use client";
import {
  DEFAULT_EMPLOYEE_TOOL_LIMIT,
  MAX_EMPLOYEE_TOOL_LIMIT,
} from "@/lib/employee-limits";
import { useJobNotifications } from "./use-job-notifications";
import * as Dialog from "@radix-ui/react-dialog";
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
  const [agents, setAgents] = useState(initial.agents);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantAgentId, setAssistantAgentId] = useState("");
  const [editing, setEditing] = useState<Agent | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [employeeStep, setEmployeeStep] = useState(0);
  const [removing, setRemoving] = useState<Agent | null>(null);
  useEffect(() => {
    if (showForm) setEmployeeStep(0);
  }, [showForm]);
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
      <Dialog.Root
        open={!!removing}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="ac-dialog-overlay" />
          <Dialog.Content className="ac-dialog au-confirm-dialog">
            <Dialog.Title>Remove {removing?.name}?</Dialog.Title>
            <Dialog.Description>
              This removes the employee from your team. Review their active
              assignments before continuing.
            </Dialog.Description>
            <div className="form-footer">
              <Dialog.Close className="button">Keep employee</Dialog.Close>
              <button
                className="button"
                disabled={pending || employeeStep !== 0}
                onClick={() =>
                  void perform(async () => {
                    if (!removing) return;
                    await request(`agents/${removing.id}`, {}, "DELETE");
                    const response = await fetch("/api/agents");
                    if (!response.ok)
                      throw new Error("Could not refresh employees.");
                    setAgents(await response.json());
                    setRemoving(null);
                  })
                }
              >
                Remove employee
              </button>
            </div>
            {error && <p role="alert">{error}</p>}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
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
          <Dialog.Root open={showForm} onOpenChange={setShowForm}>
            <Dialog.Portal>
              <Dialog.Overlay className="ac-dialog-overlay" />
              <Dialog.Content
                className="ac-dialog au-employee-dialog"
                aria-describedby="employee-description"
              >
                <div className="w-panel-heading">
                  <span className="w-icon">
                    <Bot size={18} />
                  </span>
                  <div>
                    <Dialog.Title>
                      {editing ? "Edit employee" : "Meet your next teammate"}
                    </Dialog.Title>
                    <Dialog.Description id="employee-description">
                      Give them a purpose, then decide how they work.
                    </Dialog.Description>
                  </div>
                </div>
                <div className="au-steps" aria-label="Employee setup">
                  {["Identity & brief", "Working preferences"].map(
                    (label, i) => (
                      <button
                        key={label}
                        type="button"
                        aria-current={employeeStep === i ? "step" : undefined}
                        disabled={i > employeeStep}
                        onClick={() => setEmployeeStep(i)}
                      >
                        <span>{i + 1}</span>
                        {label}
                      </button>
                    ),
                  )}
                </div>
                <form
                  onSubmit={(event) => {
                    if (employeeStep === 0) {
                      event.preventDefault();
                      if (event.currentTarget.reportValidity())
                        setEmployeeStep(1);
                    } else {
                      void saveAgent(event);
                    }
                  }}
                  key={editing?.id || "new"}
                >
                  <fieldset disabled={pending} className="w-fieldset">
                    <fieldset
                      className="au-employee-fields"
                      disabled={pending || employeeStep !== 0}
                      hidden={employeeStep !== 0}
                    >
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
                    </fieldset>
                    <fieldset
                      className="au-employee-fields"
                      disabled={pending || employeeStep !== 1}
                      hidden={employeeStep !== 1}
                    >
                      <p className="au-form-note">
                        App access is managed in Connected apps after creating
                        your employee. Existing approval rules always apply.
                      </p>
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
                          Searches, reads, and changes share this bounded
                          allowance. Saved results are reused when possible.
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
                    </fieldset>
                    <div className="form-footer">
                      <button
                        type="button"
                        className="button"
                        disabled={pending}
                        onClick={() => setShowForm(false)}
                      >
                        Cancel
                      </button>
                      {employeeStep === 0 ? (
                        <button
                          key="continue"
                          type="button"
                          className="button primary"
                          onClick={(event) => {
                            if (event.currentTarget.form?.reportValidity())
                              setEmployeeStep(1);
                          }}
                        >
                          Continue <ChevronRight size={16} />
                        </button>
                      ) : (
                        <button
                          key="save"
                          type="submit"
                          className="button primary"
                          disabled={pending || employeeStep !== 1}
                        >
                          {operation === "save" && (
                            <Loader2 size={15} className="w-spin" />
                          )}
                          {operation === "save"
                            ? "Saving..."
                            : editing
                              ? "Save changes"
                              : "Create employee"}
                        </button>
                      )}
                    </div>
                  </fieldset>
                </form>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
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
              onRemove={setRemoving}
            />
          ) : section === "automations" ? (
            <Workflows agents={agents} owner={owner} />
          ) : section === "workflows" ? (
            <>
              <div>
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
            aria-label="AUVANTRA AI assistant"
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
