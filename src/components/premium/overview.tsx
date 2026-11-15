"use client";
import { useEffect, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Ellipsis,
  GitBranch,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Users,
  Zap,
} from "lucide-react";
import { activity, performance } from "@/lib/ui/mock-data";
import { useUI } from "./state";
import {
  AgentAvatar,
  AppIcon,
  Button,
  PageHeading,
  Panel,
  SectionLink,
  Status,
} from "./shared";
import { TaskRows } from "./operations";
export function OverviewPage({ navigate }: { navigate: (id: string) => void }) {
  const ui = useUI();
  const [period, setPeriod] = useState("Last 7 days"),
    [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const pending = ui.approvals.filter((a) => a.status === "Pending");
  const active = ui.agents.filter((a) => a.status !== "Paused").length;
  return (
    <>
      <PageHeading
        title="Your working day"
        description="Your AI workforce at a glance."
        actions={
          <>
            <Button onClick={() => ui.setWizard(true)}>
              <Plus size={14} />
              Create Agent
            </Button>
            <Button variant="default" onClick={() => ui.setNewTask(true)}>
              <Play size={13} fill="currentColor" />
              Run Task
            </Button>
          </>
        }
      />
      <div className="os-overview-context">
        <span>
          <span className="os-live-dot" /> Your workforce is online
        </span>
        <span>
          <CalendarDays size={13} />
          October 21 – 27, 2026
        </span>
      </div>
      <section className="os-metrics" aria-label="Workforce metrics">
        {[
          {
            label: "Active Agents",
            value: String(active).padStart(2, "0"),
            icon: Users,
            change: "+2",
            detail: "vs. last week",
            type: "positive",
            mini: "agents",
          },
          {
            label: "Tasks Completed",
            value: "1,284",
            icon: CheckCircle2,
            change: "+18.6%",
            detail: "vs. last week",
            type: "positive",
            mini: "tasks",
          },
          {
            label: "Pending Approvals",
            value: String(pending.length).padStart(2, "0"),
            icon: ShieldCheck,
            change: pending.length ? "Needs your attention" : "All caught up",
            detail: "",
            type: pending.length ? "warning" : "positive",
            mini: "approvals",
          },
          {
            label: "Success Rate",
            value: "98.6",
            suffix: "%",
            icon: TrendingUp,
            change: "+2.4%",
            detail: "vs. last week",
            type: "positive",
            mini: "success",
          },
        ].map((m) => (
          <article className="os-metric" key={m.label}>
            <div className="os-metric-label">
              {m.label}
              <m.icon size={15} />
            </div>
            <div className="os-metric-main">
              <strong>
                {m.value}
                <small>{m.suffix}</small>
              </strong>
              <div
                className={"os-mini-bars os-mini-" + m.mini}
                aria-hidden="true"
              >
                {[24, 38, 29, 46, 37, 53, 43, 61, 52, 70, 62, 81].map(
                  (h, i) => (
                    <i
                      key={i}
                      style={{ height: Math.round(h * 0.45) + "px" }}
                    />
                  ),
                )}
              </div>
            </div>
            <div className={"os-metric-change os-" + m.type}>
              {m.type === "positive" ? (
                <ArrowUpRight size={12} />
              ) : (
                <span className="os-status-dot" />
              )}
              <b>{m.change}</b>
              <span>{m.detail}</span>
            </div>
          </article>
        ))}
      </section>
      <div className="os-mission-grid">
        <div className="os-mission-left">
          <Panel
            title="Workforce performance"
            action={
              <label className="os-period-select">
                <span className="sr-only">Chart period</span>
                <select
                  value={period}
                  onChange={(e) => setPeriod(e.target.value)}
                >
                  <option>Last 7 days</option>
                  <option>Last 30 days</option>
                </select>
                <ChevronDown size={12} />
              </label>
            }
            className="os-performance-panel"
          >
            <div className="os-chart-summary">
              <strong>
                {period === "Last 7 days" ? "1,536" : "6,428"}
                <span>tasks processed</span>
              </strong>
              <span className="os-chart-gain">
                <TrendingUp size={12} />
                18.6%<small>from previous period</small>
              </span>
              <div className="os-chart-legend">
                <span>
                  <i />
                  This period
                </span>
                <span>
                  <i />
                  Previous period
                </span>
              </div>
            </div>
            <div
              className="os-performance-chart"
              role="img"
              aria-label="Sample chart showing completed tasks trending upward over seven days"
            >
              {ready ? (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart
                    data={performance.map((p) => ({
                      ...p,
                      tasks: period === "Last 7 days" ? p.tasks : p.tasks * 4,
                      previous:
                        period === "Last 7 days" ? p.previous : p.previous * 4,
                    }))}
                    margin={{ top: 6, right: 5, left: -26, bottom: 0 }}
                  >
                    <defs>
                      <linearGradient
                        id="osChartFill"
                        x1="0"
                        y1="0"
                        x2="0"
                        y2="1"
                      >
                        <stop
                          offset="0%"
                          stopColor="#8B5CF6"
                          stopOpacity={0.17}
                        />
                        <stop
                          offset="100%"
                          stopColor="#8B5CF6"
                          stopOpacity={0}
                        />
                      </linearGradient>
                    </defs>
                    <CartesianGrid
                      vertical={false}
                      stroke="#27324A"
                      strokeDasharray="3 5"
                      opacity={0.65}
                    />
                    <XAxis
                      dataKey="day"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: "#64748B", fontSize: 10 }}
                      tickMargin={12}
                    />
                    <YAxis
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: "#64748B", fontSize: 9 }}
                      tickCount={4}
                    />
                    <Tooltip
                      contentStyle={{
                        background: "#1A2238",
                        border: "1px solid #334155",
                        borderRadius: 8,
                        fontSize: 11,
                        color: "#F8FAFC",
                      }}
                      labelStyle={{ color: "#94A3B8" }}
                    />
                    <Area
                      type="monotone"
                      dataKey="previous"
                      stroke="#536079"
                      strokeWidth={1.3}
                      strokeDasharray="4 4"
                      fill="transparent"
                      name="Previous period"
                      isAnimationActive={false}
                    />
                    <Area
                      type="monotone"
                      dataKey="tasks"
                      stroke="#8B5CF6"
                      strokeWidth={2}
                      fill="url(#osChartFill)"
                      name="Tasks processed"
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <div className="os-skeleton" style={{ height: "100%" }} />
              )}
            </div>
          </Panel>
          <Panel
            title="Recent tasks"
            action={
              <SectionLink onClick={() => navigate("tasks")}>
                View all tasks
              </SectionLink>
            }
            className="os-recent-tasks"
          >
            <TaskRows tasks={ui.tasks.slice(0, 5)} compact />
            <div className="os-panel-bottom">
              <span>
                <span className="os-live-dot" />2 tasks running right now
              </span>
              <button onClick={() => ui.setNewTask(true)}>
                Run a new task
                <ArrowRight size={12} />
              </button>
            </div>
          </Panel>
          <div className="os-bottom-grid">
            <Panel
              title="Agent activity"
              action={
                <button
                  aria-label="View all activity"
                  className="os-quiet-icon"
                  onClick={() => navigate("activity")}
                >
                  <ArrowUpRight size={14} />
                </button>
              }
            >
              <div className="os-mini-feed">
                {activity.slice(0, 3).map((e) => {
                  const a = ui.agents.find((a) => a.id === e.agentId);
                  return (
                    <button
                      key={e.id}
                      onClick={() => navigate("activity")}
                      className="os-mini-feed-row"
                    >
                      {a && <AgentAvatar agent={a} size="xs" />}
                      <span>
                        <strong>{a?.name.split(" ")[0]}</strong> {e.action}
                        <small>{e.time}</small>
                      </span>
                    </button>
                  );
                })}
              </div>
            </Panel>
            <Panel
              title="Workflow activity"
              action={
                <button
                  className="os-quiet-icon"
                  aria-label="View workflows"
                  onClick={() => navigate("workflows")}
                >
                  <ArrowUpRight size={14} />
                </button>
              }
            >
              <div className="os-mini-workflows">
                {ui.workflows.slice(0, 3).map((w) => (
                  <button key={w.id} onClick={() => ui.setWorkflow(w)}>
                    <span className="os-flow-icon">
                      <GitBranch size={14} />
                    </span>
                    <span>
                      <strong>{w.name}</strong>
                      <small>{w.lastRun}</small>
                    </span>
                    <span className="os-status-dot os-green" />
                  </button>
                ))}
              </div>
            </Panel>
          </div>
        </div>
        <aside className="os-mission-right">
          <Panel
            title="Pending approvals"
            action={
              <span className="os-count os-count-purple">{pending.length}</span>
            }
            className="os-pending-panel"
          >
            {pending.length ? (
              <>
                <p className="os-panel-intro">
                  A few things need your green light.
                </p>
                {pending.slice(0, 3).map((a) => {
                  const agent = ui.agents.find((x) => x.id === a.agentId);
                  return (
                    <button
                      className="os-approval-mini"
                      key={a.id}
                      onClick={() => ui.setReview(a)}
                    >
                      <div className="os-approval-mini-heading">
                        <AppIcon app={a.app} small />
                        <span>{agent?.name}</span>
                        <time>{a.time}</time>
                      </div>
                      <strong>{a.title}</strong>
                      <span className="os-review-link">
                        Review action
                        <ArrowRight size={12} />
                      </span>
                    </button>
                  );
                })}
                <button
                  className="os-panel-full-button"
                  onClick={() => navigate("approvals")}
                >
                  View all approvals
                  <ArrowRight size={12} />
                </button>
              </>
            ) : (
              <div className="os-caught-up">
                <CheckCircle2 size={24} />
                <strong>You’re all caught up</strong>
                <p>New proposals will appear here.</p>
              </div>
            )}
          </Panel>
          <Panel
            title="Agent status"
            action={<span className="os-caption">{active} online</span>}
          >
            <div className="os-agent-status-list">
              {ui.agents.slice(0, 5).map((a) => (
                <button key={a.id} onClick={() => navigate("agents/" + a.id)}>
                  <AgentAvatar agent={a} size="xs" />
                  <span>
                    <strong>{a.name}</strong>
                    <small>{a.role}</small>
                  </span>
                  <span
                    className={
                      "os-agent-state " +
                      (a.status === "Working" ? "is-working" : "")
                    }
                  >
                    <i />
                    {a.status === "Working" ? "Working" : "Idle"}
                  </span>
                </button>
              ))}
            </div>
            <button
              className="os-panel-full-button"
              onClick={() => navigate("agents")}
            >
              Manage workforce
              <ArrowRight size={12} />
            </button>
          </Panel>
          <Panel
            title="Connected apps"
            action={
              <button
                className="os-quiet-icon"
                aria-label="Manage integrations"
                onClick={() => navigate("integrations")}
              >
                <Plus size={14} />
              </button>
            }
          >
            <div className="os-connected-apps">
              {ui.integrations
                .filter((i) => i.connected)
                .slice(0, 4)
                .map((i) => (
                  <button key={i.id} onClick={() => navigate("integrations")}>
                    <AppIcon app={i.id} small />
                    <span>{i.name}</span>
                    <span className="os-connected-dot" />
                  </button>
                ))}
            </div>
            <div className="os-connected-footer">
              <span>
                {ui.integrations.filter((i) => i.connected).length} apps
                connected
              </span>
              <button onClick={() => navigate("integrations")}>
                Manage
                <ArrowUpRight size={11} />
              </button>
            </div>
          </Panel>
        </aside>
      </div>
    </>
  );
}
