"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Bell,
  BookOpen,
  Bot,
  CalendarDays,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock3,
  CreditCard,
  Layers3,
  LayoutDashboard,
  ListTodo,
  Loader2,
  LogOut,
  Mail,
  Menu,
  Pause,
  Play,
  Plug,
  Plus,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Users,
  Workflow,
  X,
  XCircle,
} from "lucide-react";
import type { Agent, Snapshot, Task } from "@/lib/types";
const nav = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "agents", label: "AI employees", icon: Users },
  { id: "tasks", label: "Tasks", icon: ListTodo },
  { id: "approvals", label: "Approvals", icon: ShieldCheck },
  { id: "integrations", label: "Integrations", icon: Plug },
  { id: "knowledge", label: "Knowledge base", icon: BookOpen },
];
const titles: Record<string, string> = {
  overview: "Workspace overview",
  agents: "AI employees",
  tasks: "Tasks & workflows",
  approvals: "Approval inbox",
  integrations: "Connected apps",
  knowledge: "Business knowledge",
  billing: "Plans & usage",
  activity: "Activity log",
};
const descriptions: Record<string, string> = {
  overview: "A little oversight. A lot of progress.",
  agents: "The right people for the work. Powered by AI.",
  tasks: "From a new inquiry to a job well done.",
  approvals: "Your team does the groundwork. You make the call.",
  integrations: "Bring your everyday tools into the flow.",
  knowledge: "Give your team the context to do great work.",
  billing: "A plan that grows with your team.",
  activity: "A clear record of what happened and when.",
};
const pathFor = (section: string) =>
  section === "overview" ? "/dashboard" : "/dashboard/" + section;
const date = (value: string) =>
  new Date(value).toLocaleString("en-US", {
    timeZone: "UTC",
    timeZoneName: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const statusLabel = (value: string) => value.toLowerCase().replaceAll("_", " ");
function Status({ value }: { value: string }) {
  return (
    <span className={"status " + value.toLowerCase()}>
      <span className="dot" />
      {statusLabel(value)}
    </span>
  );
}
function Avatar({
  agent,
  small = false,
}: {
  agent: Pick<Agent, "name" | "role">;
  small?: boolean;
}) {
  return (
    <span
      className={"avatar " + agent.role.toLowerCase() + (small ? " small" : "")}
    >
      <Bot size={small ? 18 : 25} />
    </span>
  );
}
function Empty({
  icon: Icon = ListTodo,
  title,
  children,
  action,
}: {
  icon?: typeof ListTodo;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon size={25} />
      </span>
      <h3>{title}</h3>
      <p>{children}</p>
      {action}
    </div>
  );
}
function Dialog({
  title,
  subtitle,
  children,
  onClose,
  wide = false,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    const el = ref.current;
    el?.focus();
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current();
      if (e.key === "Tab") {
        const focusable = el?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input, select, textarea, a[href], [tabindex="0"]',
        );
        if (!focusable?.length) return;
        const first = focusable[0],
          last = focusable[focusable.length - 1];
        if (
          e.shiftKey &&
          (document.activeElement === first || document.activeElement === el)
        ) {
          e.preventDefault();
          last.focus();
        } else if (
          !e.shiftKey &&
          (document.activeElement === last || document.activeElement === el)
        ) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", handler);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", handler);
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, []);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={"modal " + (wide ? "wide" : "")}
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p className="muted">{subtitle}</p>}
          </div>
          <button
            className="icon-button"
            aria-label="Close dialog"
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
export function LiveDashboard({
  initial,
  section,
}: {
  initial: Snapshot;
  section: string;
}) {
  const requestKey = useRef("");
  function openTask() {
    requestKey.current = crypto.randomUUID();
    setDialog("task");
  }
  const [data, setData] = useState(initial);
  const [mobile, setMobile] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(
    null,
  );
  const [pending, setPending] = useState(false);
  const [dialog, setDialog] = useState<"task" | "agent" | "help" | null>(null);
  const [editAgent, setEditAgent] = useState<Agent | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [sandbox, setSandbox] = useState<Agent | null>(null);
  const [reply, setReply] = useState<{
    subject: string;
    body: string;
    model: string;
  } | null>(null);
  const approvals = data.approvals.filter((a) => a.status === "pending");
  const completed = data.tasks.filter((t) => t.status === "COMPLETED");
  const active = data.agents.filter((a) => a.status === "active");
  useEffect(() => {
    setData(initial);
  }, [initial]);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(null), 7000);
    return () => clearTimeout(timeout);
  }, [notice]);
  useEffect(() => {
    const id = setInterval(() => {
      if (!pending && document.visibilityState === "visible")
        fetch("/api/workspace")
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => {
            if (d) setData(d);
          })
          .catch(() => {});
    }, 15000);
    return () => clearInterval(id);
  }, [pending]);
  async function api(path: string, body: unknown, method = "POST") {
    const response = await fetch("/api/" + path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Request failed");
    return result;
  }
  async function refresh() {
    const response = await fetch("/api/workspace");
    if (!response.ok)
      throw new Error("Could not refresh workspace. Please sign in again.");
    setData(await response.json());
  }
  async function run(fn: () => Promise<void>, message?: string) {
    if (pending) return;
    setPending(true);
    try {
      await fn();
      await refresh();
      if (message) setNotice({ text: message, error: false });
    } catch (e) {
      setNotice({
        text: e instanceof Error ? e.message : "Something went wrong.",
        error: true,
      });
    } finally {
      setPending(false);
    }
  }
  function newAgent() {
    setEditAgent(null);
    setDialog("agent");
  }
  function edit(a: Agent) {
    setEditAgent(a);
    setDialog("agent");
  }
  const taskList = data.tasks.filter(
    (t) =>
      (filter === "all" || t.status === filter) &&
      (!query ||
        (t.title + " " + t.email + " " + t.input)
          .toLowerCase()
          .includes(query.toLowerCase())),
  );
  const detail = data.tasks.find((t) => t.id === detailId);
  const review = data.approvals.find((a) => a.id === reviewId);
  const newTaskButton = (
    <button className="button primary" onClick={openTask}>
      <Plus size={17} /> Create task
    </button>
  );
  function taskTable(tasks: Task[]) {
    return tasks.length ? (
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Task name</th>
              <th>Assigned to</th>
              <th>Status</th>
              <th>Created</th>
              <th>
                <span className="sr-only">Details</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {tasks.map((t) => {
              const agent = data.agents.find((a) => a.id === t.agentId);
              return (
                <tr key={t.id}>
                  <td>
                    <button
                      className="task-name"
                      onClick={() => setDetailId(t.id)}
                    >
                      <span className="task-icon">
                        <Mail size={17} />
                      </span>
                      <span>
                        <strong>{t.title}</strong>
                        <small>{t.email}</small>
                      </span>
                    </button>
                  </td>
                  <td>
                    <span className="inline-person">
                      {agent && <Avatar agent={agent} small />}
                      {agent?.name || "Employee"}
                    </span>
                  </td>
                  <td>
                    <Status value={t.status} />
                  </td>
                  <td className="muted nowrap">{date(t.createdAt)}</td>
                  <td>
                    <button
                      className="icon-button"
                      aria-label={"View " + t.title}
                      onClick={() => setDetailId(t.id)}
                    >
                      <ArrowUpRight size={17} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    ) : (
      <Empty title={query ? "No matching tasks" : "Your next task starts here"}>
        {" "}
        {query
          ? "Try another search or status filter."
          : "Send your team an inquiry, then review their proposed response."}
        {!query && (
          <span className="empty-action">
            <button className="text-button" onClick={openTask}>
              Create your first task <ArrowRight size={15} />
            </button>
          </span>
        )}
      </Empty>
    );
  }
  return (
    <div className="app-shell">
      <aside className={"sidebar " + (mobile ? "open" : "")}>
        <Link href="/dashboard" className="brand">
          <span className="brand-mark">
            <Layers3 size={23} />
          </span>
          Agent<span>OS</span>
          <span className="brand-period">.</span>
        </Link>
        <button
          className="workspace-switch"
          onClick={() => {
            window.location.href = "/dashboard/knowledge";
          }}
        >
          <span className="workspace-letter">
            {data.business.name[0].toUpperCase()}
          </span>
          <span>
            <strong>{data.business.name}</strong>
            <small>My workspace</small>
          </span>
          <ChevronDown size={15} />
        </button>
        <span className="nav-caption">WORKSPACE</span>
        <nav>
          {nav.map(({ id, label, icon: Icon }) => (
            <Link
              key={id}
              href={pathFor(id)}
              className={"nav-link " + (section === id ? "selected" : "")}
              onClick={() => setMobile(false)}
            >
              <Icon size={18} />
              <span>{label}</span>
              {id === "approvals" && approvals.length > 0 && (
                <span className="nav-count">{approvals.length}</span>
              )}
              {id === "overview" && <span className="nav-active-dot" />}
            </Link>
          ))}
        </nav>
        <div className="nav-secondary">
          <span className="nav-caption">MANAGE</span>
          <Link
            href="/dashboard/activity"
            className={"nav-link " + (section === "activity" ? "selected" : "")}
          >
            <Activity size={18} />
            Activity log
          </Link>
          <Link
            href="/dashboard/billing"
            className={"nav-link " + (section === "billing" ? "selected" : "")}
          >
            <CreditCard size={18} />
            Billing & usage
          </Link>
          <button className="nav-link" onClick={() => setDialog("help")}>
            <CircleHelp size={18} />
            Help & getting started
            <ArrowUpRight size={14} />
          </button>
        </div>
        <div className="sidebar-bottom">
          <div className="usage-mini">
            <div>
              <span>
                {data.plan[0].toUpperCase() + data.plan.slice(1)} plan
              </span>
              <span>
                {data.usage} / {data.limits.tasks}
              </span>
            </div>
            <div className="progress">
              <span
                style={{
                  width:
                    Math.min((data.usage / data.limits.tasks) * 100, 100) + "%",
                }}
              />
            </div>
            <Link href="/dashboard/billing">
              Make room for more <ArrowUpRight size={13} />
            </Link>
          </div>
          <div className="profile">
            <span className="user-avatar">
              {data.viewer.name
                .split(" ")
                .map((s) => s[0])
                .slice(0, 2)
                .join("")}
            </span>
            <span>
              <strong>{data.viewer.name}</strong>
              <small>
                {data.viewer.role === "owner"
                  ? "Workspace owner"
                  : "Workspace member"}
              </small>
            </span>
            <button
              className="icon-button"
              aria-label="Sign out"
              onClick={() =>
                run(async () => {
                  await api("auth/logout", {});
                  window.location.href = "/login";
                })
              }
            >
              <LogOut size={17} />
            </button>
          </div>
        </div>
      </aside>
      {mobile && (
        <button
          aria-label="Close navigation"
          className="sidebar-scrim"
          onClick={() => setMobile(false)}
        />
      )}
      <div className="main-shell">
        <header className="topbar">
          <div className="breadcrumbs">
            <button
              className="icon-button mobile-menu"
              aria-label="Open navigation"
              onClick={() => setMobile(true)}
            >
              <Menu size={20} />
            </button>
            <span>Workspace</span>
            <ChevronRight size={13} />
            <strong>
              {section === "overview" ? "Overview" : titles[section]}
            </strong>
          </div>
          <div className="top-actions">
            <span className="demo-tag">
              <span className="dot" /> Demo mode
            </span>
            <button
              className="notification"
              aria-label="Open approval inbox"
              onClick={() => {
                window.location.href = "/dashboard/approvals";
              }}
            >
              <Bell size={19} />
              {approvals.length > 0 && <i />}
            </button>
            <span className="top-avatar">{data.viewer.name[0]}</span>
          </div>
        </header>
        <main className="main-content">
          <div className="page-heading">
            <div>
              <span className="eyebrow">YOUR WORKFORCE, IN SYNC</span>
              <h1>{titles[section]}</h1>
              <p>{descriptions[section]}</p>
            </div>
            <div className="heading-actions">
              {section === "agents" ? (
                <button className="button primary" onClick={newAgent}>
                  <Plus size={17} /> Add employee
                </button>
              ) : section === "overview" || section === "tasks" ? (
                newTaskButton
              ) : (
                <span className="quiet-label">
                  <ShieldCheck size={15} /> You're in control
                </span>
              )}
            </div>
          </div>
          {section === "overview" && (
            <>
              <section className="welcome-banner">
                <div className="welcome-copy">
                  <span className="badge light">
                    <Sparkles size={13} /> BUILT FOR YOUR BUSINESS
                  </span>
                  <h2>
                    Big ambitions.
                    <br />
                    Meet your new team.
                  </h2>
                  <p>
                    Give your AI employees the busywork.
                    <br />
                    Give yourself the space to grow.
                  </p>
                  <button
                    className="button banner-button"
                    onClick={() => {
                      window.location.href = "/dashboard/agents";
                    }}
                  >
                    Meet your workforce <ArrowUpRight size={16} />
                  </button>
                </div>
                <div className="workforce-art" aria-hidden="true">
                  <div className="art-orbit orbit-one" />
                  <div className="art-orbit orbit-two" />
                  <div className="art-pill pill-one">
                    <span className="art-check">
                      <Check size={12} />
                    </span>{" "}
                    Always on your team
                  </div>
                  <div className="art-card art-sales">
                    <span className="art-card-top">
                      <span className="art-dot" /> SALES SPECIALIST
                    </span>
                    <div className="art-bot">
                      <Bot size={42} strokeWidth={1.5} />
                    </div>
                    <strong>The conversation starter.</strong>
                    <span>Thoughtful replies. Happy customers.</span>
                    <div className="art-card-footer">
                      <span className="dot" /> Ready to help{" "}
                      <Sparkles size={14} />
                    </div>
                  </div>
                  <div className="art-card art-booking">
                    <CalendarDays size={23} />
                    <strong>Next up: a full calendar.</strong>
                    <span>Your booking specialist</span>
                    <div className="mini-calendar">
                      {["M", "T", "W", "T", "F"].map((d, i) => (
                        <span key={i} className={i === 2 ? "highlight" : ""}>
                          {d}
                          <b>{12 + i}</b>
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="art-pill pill-two">
                    <ShieldCheck size={15} /> You give the green light.
                  </div>
                  <span className="art-spark spark-one">✦</span>
                  <span className="art-spark spark-two">✧</span>
                </div>
              </section>
              <section className="metric-grid">
                {[
                  {
                    label: "Tasks processed",
                    value: completed.length,
                    icon: CheckCheck,
                    note: "Completed in this workspace",
                    style: "green",
                  },
                  {
                    label: "Active employees",
                    value: active.length,
                    icon: Users,
                    note: `${data.agents.length} employee${data.agents.length === 1 ? "" : "s"} on your team`,
                    style: "purple",
                  },
                  {
                    label: "Awaiting approval",
                    value: approvals.length,
                    icon: Clock3,
                    note: approvals.length
                      ? "Ready for your review"
                      : "You’re all caught up",
                    style: "orange",
                  },
                  {
                    label: "Demo bookings",
                    value: completed.filter((t) =>
                      t.receipts?.some((r) => r.action === "calendar.create"),
                    ).length,
                    icon: CalendarDays,
                    note: "Simulated calendar events",
                    style: "blue",
                  },
                ].map((m) => (
                  <article className="metric-card" key={m.label}>
                    <div className="metric-top">
                      <span>{m.label}</span>
                      <span className={"metric-icon " + m.style}>
                        <m.icon size={17} />
                      </span>
                    </div>
                    <strong className="metric-value">
                      {m.value.toLocaleString()}
                    </strong>
                    <small>{m.note}</small>
                  </article>
                ))}
              </section>
              <div className="overview-grid">
                <section className="panel team-panel">
                  <div className="panel-heading">
                    <div>
                      <h2>
                        Your AI team{" "}
                        <span className="count">{data.agents.length}</span>
                      </h2>
                      <p>A good day starts with a great team.</p>
                    </div>
                    <Link href="/dashboard/agents" className="text-link">
                      View all <ArrowRight size={14} />
                    </Link>
                  </div>
                  <div className="team-grid">
                    {data.agents.slice(0, 3).map((a) => (
                      <button
                        className="employee-mini"
                        key={a.id}
                        onClick={() => edit(a)}
                      >
                        <div className="employee-mini-top">
                          <Avatar agent={a} />
                          <span
                            className={
                              "online-dot " +
                              (a.status === "paused" ? "off" : "")
                            }
                          />
                        </div>
                        <h3>{a.name}</h3>
                        <p>{a.role} specialist</p>
                        <div className="employee-mini-foot">
                          <span>
                            {
                              data.tasks.filter(
                                (t) =>
                                  t.agentId === a.id &&
                                  t.status === "COMPLETED",
                              ).length
                            }{" "}
                            tasks completed
                          </span>
                          <ArrowUpRight size={14} />
                        </div>
                      </button>
                    ))}
                    {data.agents.length < 3 && (
                      <button className="add-employee" onClick={newAgent}>
                        <span>
                          <Plus size={22} />
                        </span>
                        <strong>A new pair of hands</strong>
                        <small>Add an AI employee</small>
                      </button>
                    )}
                  </div>
                </section>
                <section className="panel next-panel">
                  <div className="panel-heading">
                    <div>
                      <h2>Make yourself at home</h2>
                      <p>Your first workflow, in a few steps.</p>
                    </div>
                    <span className="onboarding-icon">
                      <Workflow size={19} />
                    </span>
                  </div>
                  {[
                    {
                      label: "Meet your first employee",
                      done: data.agents.length > 0,
                      href: "/dashboard/agents",
                    },
                    {
                      label: "Add your business knowledge",
                      done: data.audit.some(
                        (a) => a.action === "Business knowledge updated",
                      ),
                      href: "/dashboard/knowledge",
                    },
                    {
                      label: "Connect your demo apps",
                      done: data.integrations.every(
                        (i) => i.status === "connected",
                      ),
                      href: "/dashboard/integrations",
                    },
                    {
                      label: "Run your first inquiry",
                      done: data.tasks.length > 0,
                      href: "/dashboard/tasks",
                    },
                  ].map((s, i) => (
                    <Link
                      href={s.href}
                      className={"setup-step " + (s.done ? "done" : "")}
                      key={s.label}
                    >
                      <span>{s.done ? <Check size={13} /> : i + 1}</span>
                      <strong>{s.label}</strong>
                      <ChevronRight size={14} />
                    </Link>
                  ))}
                </section>
              </div>
              <section className="panel tasks-panel">
                <div className="panel-heading">
                  <div>
                    <h2>Recent tasks</h2>
                    <p>Small steps. Real progress.</p>
                  </div>
                  <Link href="/dashboard/tasks" className="text-link">
                    All tasks <ArrowRight size={14} />
                  </Link>
                </div>
                {taskTable(data.tasks.slice(0, 5))}
              </section>
              <div className="workspace-footer">
                <span>
                  <ShieldCheck size={14} /> Every action has a human in the
                  loop.
                </span>
                <span>Built for the way small businesses work.</span>
              </div>
            </>
          )}
          {section === "agents" && (
            <>
              <div className="info-strip">
                <Sparkles size={18} />
                <p>
                  Start with a supervisor. Add sales and booking specialists as
                  your team grows.
                </p>
                <span>
                  {data.agents.length} / {data.limits.agents} employees
                </span>
              </div>
              <div className="agent-grid">
                {data.agents.map((a) => (
                  <article className="panel agent-card" key={a.id}>
                    <div className="agent-card-top">
                      <Avatar agent={a} />
                      <button
                        className="icon-button"
                        aria-label={"Edit " + a.name}
                        onClick={() => edit(a)}
                      >
                        <Settings2 size={18} />
                      </button>
                    </div>
                    <h2>{a.name}</h2>
                    <p className="role-label">{a.role} specialist</p>
                    <Status value={a.status} />
                    <p className="agent-instructions">{a.instructions}</p>
                    <div className="agent-stats">
                      <div>
                        <strong>
                          {
                            data.tasks.filter(
                              (t) =>
                                t.agentId === a.id && t.status === "COMPLETED",
                            ).length
                          }
                        </strong>
                        <small>Tasks completed</small>
                      </div>
                      <div>
                        <strong>{a.toolLimit}</strong>
                        <small>Tool call limit</small>
                      </div>
                    </div>
                    <div className="agent-actions">
                      <button
                        className="button secondary"
                        onClick={() => {
                          setSandbox(a);
                          setReply(null);
                        }}
                      >
                        Test employee <ArrowUpRight size={15} />
                      </button>
                      <button
                        className="icon-button"
                        disabled={pending}
                        aria-label={
                          (a.status === "active" ? "Pause " : "Resume ") +
                          a.name
                        }
                        onClick={() =>
                          run(async () => {
                            await api(
                              "agents/" + a.id,
                              {
                                status:
                                  a.status === "active" ? "paused" : "active",
                              },
                              "PATCH",
                            );
                          }, "Employee updated.")
                        }
                      >
                        {a.status === "active" ? (
                          <Pause size={17} />
                        ) : (
                          <Play size={17} />
                        )}
                      </button>
                    </div>
                  </article>
                ))}
                <button className="add-employee large" onClick={newAgent}>
                  <span>
                    <Plus size={25} />
                  </span>
                  <h3>Grow your team</h3>
                  <p>
                    One more great mind.
                    <br />A little more breathing room.
                  </p>
                  <strong>
                    Add employee <ArrowRight size={14} />
                  </strong>
                </button>
              </div>
              <div className="info-strip subtle">
                <ShieldCheck size={18} />
                <p>
                  Employees draft and propose. Only the workspace owner can
                  approve simulated email and calendar actions.
                </p>
              </div>
            </>
          )}
          {section === "tasks" && (
            <section className="panel">
              <div className="list-toolbar">
                <div className="tabs">
                  {[
                    ["all", "All tasks"],
                    ["WAITING_APPROVAL", "Needs review"],
                    ["COMPLETED", "Completed"],
                    ["FAILED", "Failed"],
                  ].map(([id, name]) => (
                    <button
                      key={id}
                      className={filter === id ? "active" : ""}
                      onClick={() => setFilter(id)}
                    >
                      {name}
                    </button>
                  ))}
                </div>
                <label className="search">
                  <Search size={16} />
                  <input
                    aria-label="Search tasks"
                    placeholder="Search tasks…"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </label>
              </div>
              {taskTable(taskList)}
            </section>
          )}
          {section === "approvals" && (
            <>
              <div className="info-strip">
                <ShieldCheck size={19} />
                <p>
                  Review the exact recipient, message, account, and appointment
                  before approving. All execution is simulated.
                </p>
                <span>{approvals.length} pending</span>
              </div>
              <section className="panel">
                {approvals.length ? (
                  approvals.map((a) => {
                    const t = data.tasks.find((t) => t.id === a.taskId)!;
                    const expired =
                      Date.now() > new Date(a.expiresAt).getTime();
                    return (
                      <div className="approval-row" key={a.id}>
                        <span className="approval-icon">
                          <ShieldCheck size={22} />
                        </span>
                        <div>
                          <h3>{t.title}</h3>
                          <p>
                            {a.actions.length} proposed action
                            {a.actions.length > 1 ? "s" : ""} · {t.email}
                          </p>
                          <small>
                            {expired
                              ? "Expired — review to dismiss"
                              : "Expires " + date(a.expiresAt)}
                          </small>
                        </div>
                        <button
                          className="button secondary"
                          onClick={() => setReviewId(a.id)}
                        >
                          Review actions <ArrowRight size={15} />
                        </button>
                      </div>
                    );
                  })
                ) : (
                  <Empty
                    icon={CheckCircle2}
                    title="A clear inbox. A clear mind."
                  >
                    New proposals will appear here when your team prepares a
                    task.
                  </Empty>
                )}
              </section>
              {data.approvals.some((a) => a.status !== "pending") && (
                <section className="panel section-gap">
                  <div className="panel-heading">
                    <h2>Review history</h2>
                  </div>
                  {data.approvals
                    .filter((a) => a.status !== "pending")
                    .map((a) => (
                      <div className="history-row" key={a.id}>
                        <span>
                          {data.tasks.find((t) => t.id === a.taskId)?.title}
                        </span>
                        <Status value={a.status} />
                        <button
                          className="text-button"
                          onClick={() => setReviewId(a.id)}
                        >
                          View <ArrowUpRight size={14} />
                        </button>
                      </div>
                    ))}
                </section>
              )}
            </>
          )}
          {section === "integrations" && (
            <>
              <div className="info-strip">
                <Plug size={18} />
                <p>
                  Demo connectors simulate account connections and tool
                  receipts. No OAuth authorization or external data access
                  occurs.
                </p>
              </div>
              <div className="integration-grid">
                {data.integrations.map((i) => (
                  <article className="panel integration-card" key={i.provider}>
                    <span className={"provider-logo " + i.provider}>
                      {i.provider === "gmail" ? (
                        <Mail size={31} />
                      ) : (
                        <CalendarDays size={31} />
                      )}
                    </span>
                    <div className="integration-title">
                      <h2>
                        {i.provider === "gmail" ? "Gmail" : "Google Calendar"}
                      </h2>
                      <span className="badge">SIMULATOR</span>
                    </div>
                    <p>
                      {i.provider === "gmail"
                        ? "Draft thoughtful replies and simulate sending approved customer emails."
                        : "Check demo availability and simulate approved appointment bookings."}
                    </p>
                    <div className="integration-state">
                      <Status value={i.status} />
                      <small>{i.account || "No account connected"}</small>
                    </div>
                    <button
                      className={
                        "button " +
                        (i.status === "connected" ? "secondary" : "primary")
                      }
                      disabled={pending}
                      onClick={() =>
                        run(
                          async () => {
                            await api("integrations", {
                              provider: i.provider,
                              connect: i.status !== "connected",
                            });
                          },
                          i.status === "connected"
                            ? "Simulator disconnected."
                            : "Demo connection is ready.",
                        )
                      }
                    >
                      {i.status === "connected"
                        ? "Disconnect simulator"
                        : "Connect simulator"}
                      <Plug size={15} />
                    </button>
                  </article>
                ))}
              </div>
              <section className="panel coming-soon">
                <div>
                  <span className="eyebrow">FOCUSED BY DESIGN</span>
                  <h2>Two tools. One useful workflow.</h2>
                  <p>
                    Live Composio OAuth, verified account ownership, and
                    provider recovery are launch gates. The broader app catalog
                    stays disabled until vetted.
                  </p>
                </div>
                <Workflow size={48} strokeWidth={1} />
              </section>
            </>
          )}
          {section === "knowledge" && (
            <section className="panel knowledge-panel">
              <div className="panel-heading">
                <div>
                  <h2>A little context goes a long way.</h2>
                  <p>This knowledge shapes every reply your team drafts.</p>
                </div>
                <BookOpen size={21} />
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = Object.fromEntries(new FormData(e.currentTarget));
                  run(async () => {
                    await api(
                      "knowledge",
                      { ...f, duration: Number(f.duration) },
                      "PUT",
                    );
                  }, "Business knowledge saved.");
                }}
              >
                <div className="form-grid">
                  <label>
                    Business name
                    <input
                      name="name"
                      defaultValue={data.business.name}
                      minLength={2}
                      maxLength={100}
                      required
                    />
                  </label>
                  <label>
                    Time zone
                    <input
                      name="timezone"
                      defaultValue={data.business.timezone}
                      placeholder="America/New_York"
                      required
                    />
                  </label>
                </div>
                <label>
                  Services you offer
                  <textarea
                    name="services"
                    defaultValue={data.business.services}
                    rows={3}
                    minLength={5}
                    maxLength={3000}
                    required
                  />
                  <small>
                    Include service areas and any work you don’t take on.
                  </small>
                </label>
                <div className="form-grid">
                  <label>
                    Business hours
                    <input
                      name="hours"
                      defaultValue={data.business.hours}
                      minLength={3}
                      maxLength={300}
                      required
                    />
                  </label>
                  <label>
                    Appointment length (minutes)
                    <input
                      name="duration"
                      type="number"
                      defaultValue={data.business.duration}
                      min={15}
                      max={480}
                      required
                    />
                  </label>
                </div>
                <label>
                  Pricing & frequently asked questions
                  <textarea
                    name="pricing"
                    defaultValue={data.business.pricing}
                    rows={4}
                    minLength={3}
                    maxLength={2000}
                    required
                  />
                </label>
                <div className="form-footer">
                  <span className="muted">
                    <ShieldCheck size={14} /> Only available to your workspace
                  </span>
                  <button className="button primary" disabled={pending}>
                    {pending ? (
                      <Loader2 size={16} className="spin" />
                    ) : (
                      <Check size={16} />
                    )}
                    Save knowledge
                  </button>
                </div>
              </form>
            </section>
          )}
          {section === "billing" && (
            <>
              <div className="info-strip">
                <CreditCard size={18} />
                <p>
                  Plan switching is a local simulation. No payment is collected
                  and no Stripe subscription is created.
                </p>
              </div>
              <section className="panel billing-usage">
                <div>
                  <span className="eyebrow">THIS MONTH</span>
                  <h2>
                    {data.usage}{" "}
                    <span className="muted">/ {data.limits.tasks} tasks</span>
                  </h2>
                  <p>
                    Quotas are enforced by the server. Your usage resets each
                    calendar month (UTC).
                  </p>
                </div>
                <div>
                  <span>
                    {data.agents.length} of {data.limits.agents} employee slots
                    used
                  </span>
                  <div className="progress">
                    <span
                      style={{
                        width:
                          Math.min(
                            (data.usage / data.limits.tasks) * 100,
                            100,
                          ) + "%",
                      }}
                    />
                  </div>
                </div>
              </section>
              <div className="pricing-grid">
                {[
                  {
                    id: "free",
                    name: "Free",
                    price: 0,
                    agents: 1,
                    tasks: 25,
                    tag: "Find your rhythm",
                  },
                  {
                    id: "starter",
                    name: "Starter",
                    price: 29,
                    agents: 3,
                    tasks: 300,
                    tag: "More hands on deck",
                  },
                  {
                    id: "growth",
                    name: "Growth",
                    price: 99,
                    agents: 10,
                    tasks: 1500,
                    tag: "Build your momentum",
                  },
                ].map((p) => (
                  <article
                    className={
                      "panel price-card " +
                      (p.id === data.plan ? "current" : "")
                    }
                    key={p.id}
                  >
                    <div className="price-heading">
                      <h2>{p.name}</h2>
                      {p.id === data.plan && (
                        <span className="badge">CURRENT PLAN</span>
                      )}
                    </div>
                    <p>{p.tag}</p>
                    <div className="price">
                      ${p.price}
                      <span>/ month</span>
                    </div>
                    <small>Proposed pricing · demo only</small>
                    <ul>
                      <li>
                        <Check size={16} />
                        {p.agents} AI employee{p.agents > 1 ? "s" : ""}
                      </li>
                      <li>
                        <Check size={16} />
                        {p.tasks.toLocaleString()} tasks per month
                      </li>
                      <li>
                        <Check size={16} />
                        Human approval controls
                      </li>
                      <li>
                        <Check size={16} />
                        Task history & audit log
                      </li>
                    </ul>
                    <button
                      className={
                        "button full " +
                        (p.id === data.plan ? "secondary" : "primary")
                      }
                      disabled={pending || p.id === data.plan}
                      onClick={() =>
                        run(async () => {
                          await api("billing/demo-plan", { plan: p.id });
                        }, "Demo plan updated.")
                      }
                    >
                      {p.id === data.plan
                        ? "Your current plan"
                        : "Try " + p.name + " in demo"}
                      {p.id !== data.plan && <ArrowUpRight size={15} />}
                    </button>
                  </article>
                ))}
              </div>
            </>
          )}
          {section === "activity" && (
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h2>Workspace audit trail</h2>
                  <p>
                    Consequential actions are recorded in an append-only
                    database log.
                  </p>
                </div>
                <span className="count">{data.audit.length}</span>
              </div>
              {data.audit.length ? (
                <div className="audit-list">
                  {data.audit.map((a) => (
                    <div className="audit-row" key={a.id}>
                      <span>
                        <Activity size={16} />
                      </span>
                      <strong>{a.action}</strong>
                      <time>{date(a.at)}</time>
                    </div>
                  ))}
                </div>
              ) : (
                <Empty icon={Activity} title="A fresh start">
                  Create a task, connect a simulator, or update an employee to
                  start your audit trail.
                </Empty>
              )}
            </section>
          )}
        </main>
      </div>
      {notice && (
        <div
          className={"toast " + (notice.error ? "toast-error" : "")}
          role={notice.error ? "alert" : "status"}
        >
          {notice.error ? <XCircle size={19} /> : <CheckCircle2 size={19} />}
          <span>{notice.text}</span>
          <button
            className="icon-button"
            aria-label="Dismiss notification"
            onClick={() => setNotice(null)}
          >
            <X size={16} />
          </button>
        </div>
      )}
      {dialog === "task" && (
        <Dialog
          title="Hand it to your team."
          subtitle="Start with a customer inquiry. Review every action before it runs."
          onClose={() => {
            if (!pending) setDialog(null);
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const values = Object.fromEntries(new FormData(e.currentTarget));
              const appointment = values.appointment
                ? new Date(String(values.appointment)).toISOString()
                : undefined;
              run(async () => {
                const task = await api("tasks", {
                  ...values,
                  appointment,
                  idempotencyKey: requestKey.current,
                });
                setDialog(null);
                setDetailId(task.id);
              }, "Task prepared. Review its status and proposed actions.");
            }}
          >
            <label>
              Task name
              <input
                name="title"
                placeholder="New cleaning inquiry from Sarah"
                required
                minLength={3}
                maxLength={120}
              />
            </label>
            <div className="form-grid">
              <label>
                Customer email
                <input
                  name="email"
                  type="email"
                  placeholder="sarah@example.com"
                  required
                />
              </label>
              <label>
                Assign to
                <select
                  name="agentId"
                  required
                  defaultValue={active[0]?.id || ""}
                >
                  <option value="" disabled>
                    Select employee
                  </option>
                  {active.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} · {a.role}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              Customer inquiry
              <textarea
                name="input"
                rows={4}
                minLength={10}
                maxLength={8000}
                placeholder="Hi! I'm looking for a deep clean for a two-bedroom home. Could you share your rates and availability?"
                required
              />
            </label>
            <label>
              Propose a booking (optional)
              <input
                type="datetime-local"
                name="appointment"
                min={new Date(
                  Date.now() + 60000 - new Date().getTimezoneOffset() * 60000,
                )
                  .toISOString()
                  .slice(0, 16)}
              />
              <small>
                Shown in your device’s local time zone. Checks demo bookings
                only.
              </small>
            </label>
            <div className="form-notice">
              <ShieldCheck size={17} />
              <span>
                {data.geminiEnabled
                  ? "Gemini will process this inquiry and your business knowledge. Use only data you have permission to share."
                  : "Demo drafts use a fixed template; no inquiry is sent to an AI provider."}{" "}
                External actions are always simulated.
              </span>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="button secondary"
                onClick={() => setDialog(null)}
                disabled={pending}
              >
                Cancel
              </button>
              <button
                className="button primary"
                disabled={pending || !active.length}
              >
                {pending ? (
                  <Loader2 size={16} className="spin" />
                ) : (
                  <Sparkles size={16} />
                )}{" "}
                {pending ? "Preparing draft…" : "Start task"}
              </button>
            </div>
          </form>
        </Dialog>
      )}
      {dialog === "agent" && (
        <Dialog
          title={
            editAgent
              ? "Meet " + editAgent.name + "."
              : "A new addition to your team."
          }
          subtitle="Define their role, give them direction, set their limits."
          onClose={() => {
            if (!pending) setDialog(null);
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const values = Object.fromEntries(new FormData(e.currentTarget));
              run(
                async () => {
                  await api(
                    "agents" + (editAgent ? "/" + editAgent.id : ""),
                    { ...values, toolLimit: Number(values.toolLimit) },
                    editAgent ? "PATCH" : "POST",
                  );
                  setDialog(null);
                },
                editAgent ? "Employee updated." : "Your new employee is ready.",
              );
            }}
          >
            <div className="form-grid">
              <label>
                Employee name
                <input
                  name="name"
                  defaultValue={editAgent?.name}
                  placeholder="Alex"
                  minLength={1}
                  maxLength={60}
                  required
                />
              </label>
              <label>
                Role
                <select name="role" defaultValue={editAgent?.role || "Sales"}>
                  <option>Supervisor</option>
                  <option>Sales</option>
                  <option>Booking</option>
                </select>
              </label>
            </div>
            <label>
              Instructions
              <textarea
                name="instructions"
                defaultValue={
                  editAgent?.instructions ||
                  "Help customers understand our services. Prepare a friendly reply, and ask the owner to review every external action."
                }
                rows={5}
                minLength={10}
                maxLength={3000}
                required
              />
            </label>
            <div className="form-grid">
              <label>
                Status
                <select
                  name="status"
                  defaultValue={editAgent?.status || "active"}
                >
                  <option value="active">Active</option>
                  <option value="paused">Paused</option>
                </select>
              </label>
              <label>
                Max tool calls per task
                <input
                  name="toolLimit"
                  type="number"
                  min={1}
                  max={10}
                  defaultValue={editAgent?.toolLimit || 4}
                  required
                />
              </label>
            </div>
            <div className="form-notice">
              <ShieldCheck size={17} />
              <span>
                Permitted tools: Gmail send and Calendar create. External writes
                require owner approval. A booking workflow uses 3 calls
                including demo availability.
              </span>
            </div>
            <div className="modal-actions">
              {editAgent && (
                <button
                  type="button"
                  className="button secondary danger"
                  disabled={pending}
                  onClick={() =>
                    run(async () => {
                      await api("agents/" + editAgent.id, {}, "DELETE");
                      setDialog(null);
                    }, "Employee archived. Task history is preserved.")
                  }
                >
                  Archive employee
                </button>
              )}
              <button
                type="button"
                className="button secondary"
                disabled={pending}
                onClick={() => setDialog(null)}
              >
                Cancel
              </button>
              <button className="button primary" disabled={pending}>
                {pending ? (
                  <Loader2 size={16} className="spin" />
                ) : (
                  <Check size={16} />
                )}{" "}
                {editAgent ? "Save changes" : "Add employee"}
              </button>
            </div>
          </form>
        </Dialog>
      )}
      {detail && (
        <Dialog
          title={detail.title}
          subtitle={
            "Created " +
            date(detail.createdAt) +
            " · Attempt " +
            detail.attempt +
            " of 3"
          }
          wide
          onClose={() => setDetailId(null)}
        >
          <div className="detail-meta">
            <Status value={detail.status} />
            <span>
              {detail.model || "Preparing"} · {detail.email}
            </span>
          </div>
          <div className="detail-inquiry">
            <span className="eyebrow">CUSTOMER INQUIRY</span>
            <p>{detail.input}</p>
          </div>
          {detail.error && <p className="error">{detail.error}</p>}
          <h3 className="section-title">Run timeline</h3>
          <div className="timeline">
            {detail.events.map((e) => (
              <div className="timeline-item" key={e.id}>
                <span
                  className={
                    "timeline-dot " + (e.type === "COMPLETED" ? "complete" : "")
                  }
                />
                <div>
                  <strong>{statusLabel(e.type)}</strong>
                  <p>{e.message}</p>
                  <time>{date(e.at)}</time>
                </div>
              </div>
            ))}
          </div>
          {detail.receipts && (
            <div className="receipts">
              <h3>Simulator receipts</h3>
              {detail.receipts.map((r) => (
                <div key={r.id}>
                  <CheckCircle2 size={16} />
                  <span>
                    {r.action}
                    <code>{r.id}</code>
                  </span>
                  <span className="badge">SIMULATED</span>
                </div>
              ))}
            </div>
          )}
          <div className="modal-actions">
            <button
              className="button secondary"
              onClick={() => setDetailId(null)}
            >
              Close
            </button>
            {["QUEUED", "PLANNING", "WAITING_APPROVAL", "FAILED"].includes(
              detail.status,
            ) && (
              <button
                className="button secondary"
                disabled={pending}
                onClick={() =>
                  run(async () => {
                    await api("tasks/" + detail.id + "/cancel", {});
                  }, "Task cancelled.")
                }
              >
                Cancel task
              </button>
            )}
            {["FAILED", "PLANNING", "QUEUED"].includes(detail.status) && (
              <button
                className="button primary"
                disabled={pending}
                onClick={() =>
                  run(async () => {
                    await api("tasks/" + detail.id + "/retry", {});
                  }, "Retry finished. Check the task status.")
                }
              >
                Retry planning
              </button>
            )}
            {detail.status === "WAITING_APPROVAL" && (
              <button
                className="button primary"
                onClick={() => {
                  setDetailId(null);
                  setReviewId(detail.approvalId!);
                }}
              >
                Review actions <ArrowRight size={16} />
              </button>
            )}
          </div>
        </Dialog>
      )}
      {review && (
        <Dialog
          title="Give it the green light."
          subtitle={data.tasks.find((t) => t.id === review.taskId)?.title}
          wide
          onClose={() => {
            if (!pending) setReviewId(null);
          }}
        >
          <div className="detail-meta">
            <Status value={review.status} />
            <span>Expires {date(review.expiresAt)}</span>
          </div>
          {review.actions.map((a, i) => (
            <section className="action-preview" key={i}>
              <div className="action-preview-title">
                <span>
                  {a.key === "gmail.send" ? (
                    <Mail size={19} />
                  ) : (
                    <CalendarDays size={19} />
                  )}
                </span>
                <div>
                  <h3>
                    {a.key === "gmail.send"
                      ? "Send customer email"
                      : "Create calendar event"}
                  </h3>
                  <p>Account: {a.account}</p>
                </div>
                <span className="badge">SIMULATED</span>
              </div>
              <dl>
                {Object.entries(a.payload).map(([key, value]) => (
                  <div className={key === "body" ? "body-field" : ""} key={key}>
                    <dt>{key}</dt>
                    <dd>
                      {key === "start" || key === "end"
                        ? new Date(value).toLocaleString(undefined, {
                            timeZone: a.payload.timezone || "UTC",
                          }) +
                          " (" +
                          (a.payload.timezone || "UTC") +
                          ")"
                        : value}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          <div className="approval-integrity">
            <ShieldCheck size={16} />
            <span>
              These exact actions are frozen. Any payload change invalidates
              approval.
            </span>
            <code title={review.hash}>{review.hash.slice(0, 12)}…</code>
          </div>
          {review.status === "pending" && (
            <div className="modal-actions">
              <button
                className="button secondary danger"
                disabled={pending}
                onClick={() =>
                  run(async () => {
                    await api("approvals/" + review.id + "/decision", {
                      decision: "reject",
                      hash: review.hash,
                    });
                    setReviewId(null);
                  }, "Proposal rejected. No actions executed.")
                }
              >
                <X size={16} />
                Reject
              </button>
              <button
                className="button primary"
                disabled={pending}
                onClick={() =>
                  run(async () => {
                    await api("approvals/" + review.id + "/decision", {
                      decision: "approve",
                      hash: review.hash,
                    });
                    setReviewId(null);
                  }, "Approved. Simulator receipts recorded; no external actions occurred.")
                }
              >
                {pending ? (
                  <Loader2 className="spin" size={16} />
                ) : (
                  <Check size={16} />
                )}
                Approve & simulate
              </button>
            </div>
          )}
        </Dialog>
      )}
      {sandbox && (
        <Dialog
          title={"Test " + sandbox.name}
          subtitle="A safe place to try a sample inquiry. No tools will run."
          onClose={() => {
            if (!pending) setSandbox(null);
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const input = new FormData(e.currentTarget).get("input");
              run(async () => {
                const result = await api("agents/" + sandbox.id + "/test", {
                  input,
                });
                setReply({ ...result.draft, model: result.model });
              });
            }}
          >
            <label>
              Sample inquiry
              <textarea
                name="input"
                rows={4}
                required
                minLength={10}
                maxLength={3000}
                placeholder="Hi! Do you offer move-out cleaning? I'd love a quote."
              />
            </label>
            <p className="muted sandbox-note">
              {data.geminiEnabled
                ? "Submitted text is sent to Gemini. Use synthetic data."
                : "Demo mode uses a fixed draft template. Enable Gemini on the server for model-generated drafts."}
            </p>
            <button className="button primary" disabled={pending}>
              {pending ? (
                <Loader2 size={16} className="spin" />
              ) : (
                <Send size={16} />
              )}
              Test draft
            </button>
          </form>
          {reply && (
            <div className="sandbox-reply">
              <span className="eyebrow">{reply.model}</span>
              <h3>{reply.subject}</h3>
              <p>{reply.body}</p>
            </div>
          )}
        </Dialog>
      )}
      {dialog === "help" && (
        <Dialog
          title="Your first workflow."
          subtitle="From a new inquiry to a reviewed proposal."
          onClose={() => setDialog(null)}
        >
          <ol className="help-steps">
            <li>
              <strong>Make it your business.</strong>
              <p>Add services, prices, and opening hours in Knowledge base.</p>
            </li>
            <li>
              <strong>Connect the demo apps.</strong>
              <p>Enable Gmail and Calendar simulators in Integrations.</p>
            </li>
            <li>
              <strong>Hand over a task.</strong>
              <p>
                Create an inquiry with a synthetic customer email and optional
                booking time.
              </p>
            </li>
            <li>
              <strong>Review before it runs.</strong>
              <p>
                Open the approval, inspect every field, then approve or reject.
              </p>
            </li>
            <li>
              <strong>See what happened.</strong>
              <p>
                Task timelines and simulator receipts show the result. No real
                email or booking occurs.
              </p>
            </li>
          </ol>
          <div className="form-notice">
            <CircleHelp size={17} />
            <span>
              Accounts and workspace membership use Supabase. Simulator data
              uses a persistent local database. Live Composio actions, durable
              jobs, and Stripe remain future work. See the repository README.
            </span>
          </div>
        </Dialog>
      )}
    </div>
  );
}
