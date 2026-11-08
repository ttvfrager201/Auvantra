"use client";
import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Bot,
  BrainCircuit,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Copy,
  FileText,
  GitBranch,
  Mail,
  MessageSquare,
  Play,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  Users,
  Workflow,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { demoIntegrations, type DemoAgent } from "@/lib/ui/mock-data";
import { useUI } from "./state";
import { AgentAvatar, AppIcon, Button, Priority, Status, Tabs } from "./shared";
import { WorkflowGraph } from "./operations";
const roles = [
  {
    name: "Sales Development",
    description: "Qualify leads and start conversations.",
    icon: Users,
    color: "purple",
  },
  {
    name: "Customer Success",
    description: "Help customers feel taken care of.",
    icon: MessageSquare,
    color: "blue",
  },
  {
    name: "Research Analyst",
    description: "Find clarity in complex information.",
    icon: BrainCircuit,
    color: "cyan",
  },
  {
    name: "Operations Coordinator",
    description: "Keep the day-to-day running smoothly.",
    icon: Workflow,
    color: "amber",
  },
  {
    name: "Content Specialist",
    description: "Bring your brand’s voice to life.",
    icon: FileText,
    color: "pink",
  },
  {
    name: "Finance Assistant",
    description: "Make sense of your business numbers.",
    icon: BookOpen,
    color: "green",
  },
];
export function PreviewDialogs() {
  const ui = useUI(),
    pathname = usePathname(),
    router = useRouter();
  const base = pathname.startsWith("/design") ? "/design" : "/dashboard";
  const [step, setStep] = useState(0),
    [role, setRole] = useState(roles[0]),
    [name, setName] = useState(""),
    [description, setDescription] = useState(""),
    [instructions, setInstructions] = useState(
      "Work thoughtfully and use the approved business knowledge. Ask for human approval before taking any external action.",
    ),
    [tools, setTools] = useState(["gmail", "hubspot"]),
    [error, setError] = useState(""),
    [logTab, setLogTab] = useState("Overview");
  useEffect(() => {
    if (ui.wizard) {
      setStep(0);
      setName("");
      setDescription("");
      setRole(roles[0]);
      setTools(["gmail", "hubspot"]);
      setError("");
    }
  }, [ui.wizard]);
  function next() {
    if (step === 1 && name.trim().length < 2) {
      setError("Give your employee a name with at least 2 characters.");
      return;
    }
    if (step === 2 && instructions.trim().length < 10) {
      setError("Add at least 10 characters of instructions.");
      return;
    }
    setError("");
    setStep((s) => s + 1);
  }
  function create() {
    const agent: DemoAgent = {
      id:
        name.toLowerCase().replace(/[^a-z0-9]+/g, "-") +
        "-" +
        Date.now().toString(36),
      name: name.trim(),
      role: role.name,
      initials: name
        .trim()
        .split(" ")
        .map((n) => n[0])
        .slice(0, 2)
        .join("")
        .toUpperCase(),
      color: role.color,
      status: "Active",
      description: description || role.description,
      apps: tools,
      tasks: 0,
      lastActive: "Just created",
      instructions,
    };
    ui.setAgents((a) => [...a, agent]);
    ui.setWizard(false);
    ui.notify(name.trim() + " added to your demo workforce.");
  }
  function decision(status: "Approved" | "Rejected") {
    if (!ui.review) return;
    const id = ui.review.id;
    ui.setApprovals((old) =>
      old.map((a) => (a.id === id ? { ...a, status } : a)),
    );
    ui.setReview(null);
    ui.notify(
      status === "Approved"
        ? "Action approved in this preview. No external action was executed."
        : "Action rejected in this preview.",
    );
  }
  const taskAgent = ui.agents.find((a) => a.id === ui.task?.agentId);
  const reviewAgent = ui.agents.find((a) => a.id === ui.review?.agentId);
  return (
    <>
      <Dialog open={ui.wizard} onOpenChange={ui.setWizard}>
        <DialogContent className="os-agent-wizard">
          <div className="os-dialog-eyebrow">
            <span>
              <Sparkles size={15} />
            </span>
            GROW YOUR WORKFORCE
          </div>
          <DialogTitle>A new kind of teammate.</DialogTitle>
          <DialogDescription>
            A little direction is all it takes to get started.
          </DialogDescription>
          <div className="os-wizard-steps">
            {["Role", "Identity", "Instructions", "Tools", "Review"].map(
              (s, i) => (
                <div
                  key={s}
                  className={
                    (i === step ? "is-current " : "") +
                    (i < step ? "is-complete" : "")
                  }
                >
                  <span>{i < step ? <Check size={11} /> : i + 1}</span>
                  <strong>{s}</strong>
                  {i < 4 && <i />}
                </div>
              ),
            )}
          </div>
          <div className="os-wizard-body">
            {step === 0 ? (
              <>
                <h3>What should your employee specialize in?</h3>
                <p>Choose a focused role. You can refine the details next.</p>
                <div className="os-role-grid">
                  {roles.map((r) => (
                    <button
                      key={r.name}
                      className={
                        "os-role-card " +
                        (r.name === role.name ? "is-selected" : "")
                      }
                      onClick={() => setRole(r)}
                    >
                      <span className={"os-role-icon os-" + r.color}>
                        <r.icon size={18} />
                      </span>
                      <strong>{r.name}</strong>
                      <small>{r.description}</small>
                      {r.name === role.name && (
                        <CheckCircle2 size={14} className="os-role-check" />
                      )}
                    </button>
                  ))}
                </div>
              </>
            ) : step === 1 ? (
              <>
                <h3>Put a name to the role.</h3>
                <p>
                  A memorable identity for your new {role.name.toLowerCase()}{" "}
                  employee.
                </p>
                <div className="os-identity-preview">
                  <span
                    className={"os-agent-avatar os-avatar-lg os-" + role.color}
                  >
                    {name ? (
                      name
                        .split(" ")
                        .map((n) => n[0])
                        .slice(0, 2)
                        .join("")
                        .toUpperCase()
                    ) : (
                      <Bot size={25} />
                    )}
                  </span>
                  <div>
                    <strong>{name || "Your new employee"}</strong>
                    <span>{role.name}</span>
                  </div>
                </div>
                <label className="os-field-label">
                  Employee name
                  <input
                    className="os-input"
                    autoFocus
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={60}
                    placeholder="e.g. Alex Morgan"
                  />
                </label>
                <label className="os-field-label">
                  Short description
                  <textarea
                    className="os-textarea"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    rows={3}
                    maxLength={300}
                    placeholder="What makes this employee a great addition to your team?"
                  />
                </label>
              </>
            ) : step === 2 ? (
              <>
                <h3>Great work starts with clear instructions.</h3>
                <p>Define their goals, tone, and boundaries.</p>
                <label className="os-field-label">
                  Employee instructions
                  <textarea
                    className="os-textarea os-wizard-instructions"
                    rows={8}
                    value={instructions}
                    maxLength={3000}
                    onChange={(e) => setInstructions(e.target.value)}
                  />
                  <small>{instructions.length} / 3,000 characters</small>
                </label>
                <div className="os-soft-callout">
                  <ShieldCheck size={16} />
                  <span>
                    Human approval is required before external actions. This
                    preview never calls a model or executes tools.
                  </span>
                </div>
              </>
            ) : step === 3 ? (
              <>
                <h3>The right tools for the job.</h3>
                <p>
                  Select the applications to show on this employee’s profile.
                </p>
                <div className="os-wizard-tools">
                  {demoIntegrations.slice(0, 7).map((app) => (
                    <label
                      key={app.id}
                      className={tools.includes(app.id) ? "is-selected" : ""}
                    >
                      <AppIcon app={app.id} small />
                      <span>
                        {app.name}
                        <small>{app.category}</small>
                      </span>
                      <input
                        type="checkbox"
                        checked={tools.includes(app.id)}
                        onChange={() =>
                          setTools((t) =>
                            t.includes(app.id)
                              ? t.filter((x) => x !== app.id)
                              : [...t, app.id],
                          )
                        }
                      />
                    </label>
                  ))}
                </div>
                <span className="os-caption">
                  Visual permissions only · No accounts are connected
                </span>
              </>
            ) : (
              <>
                <h3>Meet your newest team member.</h3>
                <p>
                  A quick review before you add them to this demo workspace.
                </p>
                <div className="os-review-agent">
                  <AgentAvatar
                    agent={{
                      initials: name
                        .split(" ")
                        .map((n) => n[0])
                        .slice(0, 2)
                        .join("")
                        .toUpperCase(),
                      color: role.color,
                    }}
                    size="lg"
                  />
                  <div>
                    <h3>{name}</h3>
                    <p>{role.name}</p>
                  </div>
                  <Status status="Active" />
                </div>
                <dl className="os-property-list">
                  <div>
                    <dt>Description</dt>
                    <dd>{description || role.description}</dd>
                  </div>
                  <div>
                    <dt>Connected tools</dt>
                    <dd>
                      {tools.length
                        ? tools.map((t) => <AppIcon key={t} app={t} small />)
                        : "No tools selected"}
                    </dd>
                  </div>
                  <div>
                    <dt>Approval policy</dt>
                    <dd>
                      <ShieldCheck size={12} />
                      Every external action
                    </dd>
                  </div>
                  <div>
                    <dt>Environment</dt>
                    <dd>UI preview only</dd>
                  </div>
                </dl>
                <div className="os-review-instructions">
                  <span className="os-eyebrow">INSTRUCTIONS</span>
                  <p>{instructions}</p>
                </div>
              </>
            )}
            {error && (
              <p className="os-field-error" role="alert">
                {error}
              </p>
            )}
          </div>
          <div className="os-wizard-footer">
            <span>
              Step {step + 1} of 5<span> · Local preview</span>
            </span>
            <div>
              {step > 0 ? (
                <Button
                  onClick={() => {
                    setError("");
                    setStep((s) => s - 1);
                  }}
                >
                  <ArrowLeft size={13} />
                  Back
                </Button>
              ) : (
                <Button onClick={() => ui.setWizard(false)}>Cancel</Button>
              )}
              {step < 4 ? (
                <Button variant="default" onClick={next}>
                  Continue
                  <ArrowRight size={13} />
                </Button>
              ) : (
                <Button variant="default" onClick={create}>
                  <Plus size={13} />
                  Create agent
                </Button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={ui.newTask} onOpenChange={ui.setNewTask}>
        <DialogContent>
          <div className="os-dialog-eyebrow">
            <span>
              <Zap size={15} />
            </span>
            A LITTLE LESS BUSYWORK
          </div>
          <DialogTitle>What can your team take off your hands?</DialogTitle>
          <DialogDescription>
            Add a sample task to this preview. No workflow will execute.
          </DialogDescription>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const task = {
                id: "AOS-" + (1285 + ui.tasks.length - 8),
                title: String(f.get("title")),
                description:
                  String(f.get("description")) ||
                  "Sample task created in the UI preview.",
                agentId: String(f.get("agent")),
                status: "Queued" as const,
                priority: String(f.get("priority")) as
                  "High" | "Medium" | "Low",
                created: "Just now",
                updated: "Just now",
                workflow: "Manual task",
              };
              ui.setTasks((old) => [task, ...old]);
              ui.setNewTask(false);
              ui.setTask(task);
              ui.notify(
                "Sample task added to the queue. No execution started.",
              );
            }}
          >
            <label className="os-field-label">
              Task name
              <input
                className="os-input"
                name="title"
                required
                minLength={3}
                maxLength={120}
                placeholder="e.g. Prepare a follow-up for a new lead"
              />
            </label>
            <div className="os-form-grid">
              <label className="os-field-label">
                Assign to
                <select className="os-input" name="agent">
                  {ui.agents
                    .filter((a) => a.status !== "Paused")
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </select>
              </label>
              <label className="os-field-label">
                Priority
                <select className="os-input" name="priority">
                  <option>Medium</option>
                  <option>High</option>
                  <option>Low</option>
                </select>
              </label>
            </div>
            <label className="os-field-label">
              A little context
              <textarea
                className="os-textarea"
                name="description"
                rows={4}
                maxLength={2000}
                placeholder="What does a great outcome look like?"
              />
            </label>
            <div className="os-dialog-actions">
              <Button type="button" onClick={() => ui.setNewTask(false)}>
                Cancel
              </Button>
              <Button variant="default">
                <Plus size={13} />
                Create sample task
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!ui.task}
        onOpenChange={(open) => {
          if (!open) ui.setTask(null);
        }}
      >
        <DialogContent drawer>
          <div className="os-drawer-top">
            <span className="os-mono">{ui.task?.id}</span>
            <span>Task details</span>
          </div>
          <DialogTitle>{ui.task?.title}</DialogTitle>
          <DialogDescription>{ui.task?.workflow}</DialogDescription>
          {ui.task && (
            <>
              <div className="os-task-drawer-status">
                <Status status={ui.task.status} />
                <Priority value={ui.task.priority} />
              </div>
              <Tabs
                items={["Overview", "Run log"]}
                value={logTab}
                onChange={setLogTab}
              />
              {logTab === "Overview" ? (
                <>
                  <div className="os-drawer-section">
                    <h3>Description</h3>
                    <p>{ui.task.description}</p>
                  </div>
                  <dl className="os-property-list os-drawer-properties">
                    <div>
                      <dt>Assigned to</dt>
                      <dd>
                        {taskAgent && (
                          <AgentAvatar agent={taskAgent} size="xs" />
                        )}
                        {taskAgent?.name}
                      </dd>
                    </div>
                    <div>
                      <dt>Created</dt>
                      <dd>{ui.task.created}</dd>
                    </div>
                    <div>
                      <dt>Last activity</dt>
                      <dd>{ui.task.updated}</dd>
                    </div>
                    <div>
                      <dt>Workflow</dt>
                      <dd>
                        <GitBranch size={12} />
                        {ui.task.workflow}
                      </dd>
                    </div>
                  </dl>
                  <div className="os-drawer-section">
                    <h3>Task timeline</h3>
                    <div className="os-run-timeline">
                      {[
                        "Task received and validated",
                        "Employee assigned",
                        "Business context reviewed",
                        ui.task.status === "Completed"
                          ? "Sample task completed"
                          : ui.task.status === "Failed"
                            ? "Simulated provider rate limit"
                            : ui.task.status === "In review"
                              ? "Waiting for human approval"
                              : ui.task.status === "Queued"
                                ? "Waiting in the demo queue"
                                : "Draft preparation in progress",
                      ].map((step, i) => (
                        <div key={step}>
                          <span
                            className={i === 3 ? "os-timeline-current" : ""}
                          >
                            {i < 3 ? <Check size={10} /> : <Clock3 size={10} />}
                          </span>
                          <div>
                            <strong>{step}</strong>
                            <small>
                              {i === 0
                                ? "10:42:01"
                                : i === 1
                                  ? "10:42:02"
                                  : i === 2
                                    ? "10:42:04"
                                    : "Just now"}{" "}
                              · Sample event
                            </small>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <div className="os-log-view">
                  <div>
                    <span>
                      <Terminal size={13} />
                      Sample execution log
                    </span>
                    <button
                      aria-label="Copy sample logs"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(
                            "10:42:01 INFO Task received\n10:42:02 INFO Employee assigned\n10:42:04 INFO Context reviewed\n10:42:05 INFO UI simulation only; no external calls",
                          );
                          ui.notify("Sample logs copied.");
                        } catch {
                          ui.notify(
                            "Clipboard access is unavailable in this browser.",
                          );
                        }
                      }}
                    >
                      <Copy size={13} />
                    </button>
                  </div>
                  <pre>
                    <span>10:42:01</span> <b>INFO</b> Task received{"\n"}
                    <span>10:42:02</span> <b>INFO</b> Employee assigned{"\n"}
                    <span>10:42:04</span> <b>INFO</b> Context reviewed{"\n"}
                    <span>10:42:05</span> <b>INFO</b> Demo status:{" "}
                    {ui.task.status}
                    {"\n"}
                    <span>10:42:05</span> <b>INFO</b> No external calls
                    performed
                  </pre>
                </div>
              )}
              <div className="os-drawer-bottom">
                <span>
                  <ShieldCheck size={13} />
                  UI demonstration · No task executed
                </span>
                <Button onClick={() => ui.setTask(null)}>Close</Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!ui.review}
        onOpenChange={(open) => {
          if (!open) ui.setReview(null);
        }}
      >
        <DialogContent className="os-review-dialog">
          <div className="os-dialog-eyebrow">
            <span>
              <ShieldCheck size={15} />
            </span>
            REVIEW BEFORE IT HAPPENS
          </div>
          <DialogTitle>{ui.review?.title}</DialogTitle>
          <DialogDescription>{ui.review?.description}</DialogDescription>
          {ui.review && (
            <>
              <div className="os-approval-review-meta">
                {reviewAgent && <AgentAvatar agent={reviewAgent} size="sm" />}
                <div>
                  <strong>{reviewAgent?.name}</strong>
                  <small>Requested {ui.review.time}</small>
                </div>
                <Status status={ui.review.status} />
              </div>
              <div className="os-action-payload">
                <div>
                  <AppIcon app={ui.review.app} small />
                  <strong>
                    {ui.review.app === "gmail"
                      ? "Send email"
                      : ui.review.app === "calendar"
                        ? "Create calendar event"
                        : "Publish document"}
                  </strong>
                  <span>Sample action</span>
                </div>
                <dl>
                  <div>
                    <dt>Account</dt>
                    <dd>team@acme.example</dd>
                  </div>
                  <div>
                    <dt>{ui.review.app === "gmail" ? "To" : "Destination"}</dt>
                    <dd>{ui.review.recipient}</dd>
                  </div>
                  <div>
                    <dt>{ui.review.app === "gmail" ? "Subject" : "Title"}</dt>
                    <dd>{ui.review.subject}</dd>
                  </div>
                </dl>
                <div className="os-action-body">{ui.review.body}</div>
              </div>
              <div className="os-soft-callout">
                <ShieldCheck size={15} />
                <span>
                  Review the exact action above. Approval updates this preview
                  only; no email, booking, or publication occurs.
                </span>
              </div>
              <div className="os-dialog-actions">
                {ui.review.status === "Pending" ? (
                  <>
                    <Button
                      variant="destructive"
                      onClick={() => decision("Rejected")}
                    >
                      <X size={13} />
                      Reject
                    </Button>
                    <Button
                      variant="default"
                      onClick={() => decision("Approved")}
                    >
                      <Check size={13} />
                      Approve action
                    </Button>
                  </>
                ) : (
                  <Button onClick={() => ui.setReview(null)}>
                    Close review
                  </Button>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!ui.workflow}
        onOpenChange={(open) => {
          if (!open) ui.setWorkflow(null);
        }}
      >
        <DialogContent className="os-workflow-dialog">
          <div className="os-dialog-eyebrow">
            <span>
              <GitBranch size={15} />
            </span>
            WORKFLOW OVERVIEW
          </div>
          <DialogTitle>{ui.workflow?.name}</DialogTitle>
          <DialogDescription>{ui.workflow?.description}</DialogDescription>
          {ui.workflow && (
            <>
              <div className="os-workflow-dialog-stats">
                <Status status={ui.workflow.status} />
                <span>{ui.workflow.runs} sample runs</span>
                <span>{ui.workflow.success}% success</span>
              </div>
              <WorkflowGraph workflow={ui.workflow} mini />
              <div className="os-workflow-step-list">
                {ui.workflow.steps.map((s, i) => (
                  <div key={s}>
                    <span>{i + 1}</span>
                    <strong>{s}</strong>
                    <span>
                      {s.toLowerCase().includes("approval") ||
                      s.toLowerCase().includes("review") ? (
                        <>
                          <ShieldCheck size={12} />
                          Human review
                        </>
                      ) : (
                        <>
                          <Bot size={12} />
                          Agent action
                        </>
                      )}
                    </span>
                  </div>
                ))}
              </div>
              <div className="os-dialog-actions">
                <span className="os-caption">
                  Visual workflow only · No execution
                </span>
                <Button onClick={() => ui.setWorkflow(null)}>Close</Button>
                <Button
                  variant="default"
                  onClick={() => {
                    ui.setWorkflow(null);
                    router.push(base + "/tasks");
                  }}
                >
                  View tasks
                  <ArrowRight size={13} />
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={ui.help} onOpenChange={ui.setHelp}>
        <DialogContent>
          <div className="os-dialog-eyebrow">
            <span>
              <Sparkles size={15} />
            </span>
            WELCOME TO AUVANTRA
          </div>
          <DialogTitle>Your workforce, in sync.</DialogTitle>
          <DialogDescription>
            A quick tour of your AI workforce operating system.
          </DialogDescription>
          <div className="os-help-steps">
            {[
              {
                icon: Users,
                title: "Build your team",
                copy: "Explore your employees, or walk through the five-step agent wizard.",
              },
              {
                icon: GitBranch,
                title: "Connect the steps",
                copy: "See how focused workflows bring tools, employees, and human review together.",
              },
              {
                icon: ShieldCheck,
                title: "Stay in control",
                copy: "Inspect proposals and make approval decisions in the local preview.",
              },
              {
                icon: Search,
                title: "Find your flow",
                copy: "Press Ctrl or ⌘ + K to jump to any page, employee, or quick action.",
              },
            ].map((s) => (
              <div key={s.title}>
                <span>
                  <s.icon size={18} />
                </span>
                <div>
                  <strong>{s.title}</strong>
                  <p>{s.copy}</p>
                </div>
              </div>
            ))}
          </div>
          <div className="os-soft-callout">
            <ShieldCheck size={16} />
            <span>
              This interface uses sample data and local state. Nothing is sent
              to a model, integration, or payment provider. Your existing
              connected workspace is available from the workspace menu.
            </span>
          </div>
          <div className="os-dialog-actions">
            <Button variant="default" onClick={() => ui.setHelp(false)}>
              Let’s get started
              <ArrowRight size={13} />
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
