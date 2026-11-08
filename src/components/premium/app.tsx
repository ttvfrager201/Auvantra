"use client";
import { BrandLogo } from "@/components/brand-logo";
import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Command } from "cmdk";
import {
  Activity,
  ArrowDownToLine,
  ArrowRight,
  ArrowUpRight,
  Bell,
  BookOpen,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  CircleHelp,
  Command as CommandIcon,
  CreditCard,
  ExternalLink,
  FolderKanban,
  GitBranch,
  Home,
  LayoutDashboard,
  Layers3,
  ListTodo,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Users,
  Workflow,
  X,
  Zap,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useUI } from "./state";
import { AgentAvatar, DemoNote } from "./shared";
import {
  OverviewPage,
  AgentsPage,
  AgentDetailPage,
  WorkflowsPage,
  TasksPage,
  ApprovalsPage,
  IntegrationsPage,
  KnowledgePage,
  ActivityPage,
  BillingPage,
  SettingsPage,
} from "./pages";
import { PreviewDialogs } from "./dialogs";
export const navigation = [
  { id: "overview", name: "Overview", icon: LayoutDashboard },
  { id: "agents", name: "AI Employees", icon: Users },
  { id: "workflows", name: "Workflows", icon: GitBranch },
  { id: "tasks", name: "Tasks", icon: ListTodo },
  { id: "approvals", name: "Approvals", icon: ShieldCheck },
  { id: "integrations", name: "Integrations", icon: Layers3 },
  { id: "knowledge", name: "Knowledge", icon: BookOpen },
  { id: "activity", name: "Activity", icon: Activity },
  { id: "billing", name: "Billing", icon: CreditCard },
  { id: "settings", name: "Settings", icon: Settings },
];
export function PremiumApp({
  section: provided,
  liveControl,
}: {
  section?: string;
  liveControl?: ReactNode;
}) {
  const ui = useUI(),
    pathname = usePathname(),
    router = useRouter();
  const base = pathname.startsWith("/design") ? "/design" : "/dashboard";
  const segments = pathname.split("/").filter(Boolean).slice(1);
  const section = provided || segments[0] || "overview";
  const agentId = section === "agents" ? segments[1] : undefined;
  const [mobile, setMobile] = useState(false),
    [command, setCommand] = useState(false),
    [notificationsRead, setNotificationsRead] = useState(false);
  const pending = ui.approvals.filter((a) => a.status === "Pending").length;
  const href = (id: string) => base + (id === "overview" ? "" : "/" + id);
  const navigate = (id: string) => {
    router.push(href(id));
    setCommand(false);
    setMobile(false);
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommand((v) => !v);
      }
      if (e.key === "Escape") setMobile(false);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);
  useEffect(() => {
    setMobile(false);
  }, [pathname]);
  useEffect(() => {
    if (!ui.notice) return;
    const timer = setTimeout(ui.dismiss, 4500);
    return () => clearTimeout(timer);
  }, [ui.notice]);
  return (
    <div
      className={
        "os-root " +
        (ui.collapsed ? "os-collapsed " : "") +
        (ui.compact ? "os-compact" : "")
      }
    >
      <aside
        className={"os-sidebar " + (mobile ? "os-sidebar-open" : "")}
        aria-label="Main navigation"
      >
        <div className="os-brand-row">
          <Link href={base} className="os-brand" aria-label="Auvantra overview">
            <span className="os-logomark">
              <BrandLogo size={32} />
            </span>
            <span>Auvantra</span>
            <span className="os-beta">BETA</span>
          </Link>
          <Button
            variant="ghost"
            size="icon"
            className="os-collapse-button"
            aria-label={ui.collapsed ? "Expand sidebar" : "Collapse sidebar"}
            onClick={() => ui.setCollapsed(!ui.collapsed)}
          >
            {ui.collapsed ? (
              <PanelLeftOpen size={15} />
            ) : (
              <PanelLeftClose size={15} />
            )}
          </Button>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className="os-workspace-switch">
              <span className="os-workspace-avatar">
                A<span />
              </span>
              <span className="os-workspace-copy">
                <strong>{ui.workspace}</strong>
                <small>
                  Workspace <span>Demo</span>
                </small>
              </span>
              <ChevronsUpDown size={13} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuLabel>YOUR WORKSPACES</DropdownMenuLabel>
            <DropdownMenuItem>
              <span className="os-menu-avatar">A</span>
              {ui.workspace}
              <Check size={14} className="os-push-right" />
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => navigate("settings")}>
              <Settings size={14} />
              Workspace settings
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                ui.notify(
                  "Workspace creation is available in the connected workspace.",
                )
              }
            >
              <Plus size={14} />
              Create a workspace
            </DropdownMenuItem>
            {liveControl ? (
              <div className="os-menu-live">{liveControl}</div>
            ) : (
              <DropdownMenuItem
                onSelect={() => {
                  window.location.href = "/dashboard?workspace=live";
                }}
              >
                <ExternalLink size={14} />
                Open connected workspace
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <button className="os-sidebar-search" onClick={() => setCommand(true)}>
          <Search size={14} />
          <span>Search anything</span>
          <kbd>⌘ K</kbd>
        </button>
        <nav className="os-nav">
          <span className="os-nav-label">WORKSPACE</span>
          {navigation.map(({ id, name, icon: Icon }, i) => (
            <div key={id}>
              {i === 5 && (
                <span className="os-nav-label os-nav-gap">RESOURCES</span>
              )}
              {i === 8 && (
                <span className="os-nav-label os-nav-gap">MANAGE</span>
              )}
              <Link
                href={href(id)}
                aria-current={section === id ? "page" : undefined}
                className={"os-nav-item " + (section === id ? "is-active" : "")}
                title={ui.collapsed ? name : undefined}
              >
                <Icon size={16} />
                <span>{name}</span>
                {id === "approvals" && pending > 0 && <b>{pending}</b>}
                {section === id && id !== "approvals" && <i />}
              </Link>
            </div>
          ))}
        </nav>
        <div className="os-sidebar-bottom">
          <div className="os-plan-mini">
            <div>
              <span>
                <Zap size={13} /> {ui.plan} plan
              </span>
              <span>26%</span>
            </div>
            <div className="os-progress">
              <i style={{ width: "26%" }} />
            </div>
            <Link href={href("billing")}>
              1,284 <span>/ 5,000 tasks used</span>
              <ArrowUpRight size={11} />
            </Link>
          </div>
          <button className="os-help-button" onClick={() => ui.setHelp(true)}>
            <CircleHelp size={15} />
            <span>Help & getting started</span>
            <ArrowUpRight size={12} />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="os-user-menu">
                <span className="os-profile-avatar">JL</span>
                <span>
                  <strong>Jamie Lee</strong>
                  <small>Workspace admin</small>
                </span>
                <ChevronsUpDown size={13} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start">
              <DropdownMenuLabel>
                jamie@acme.example · sample profile
              </DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => navigate("settings")}>
                <Settings size={14} />
                Profile & preferences
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => ui.setHelp(true)}>
                <CircleHelp size={14} />
                Help center
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  window.location.href = "/dashboard?workspace=live";
                }}
              >
                <ExternalLink size={14} />
                Connected workspace
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </aside>
      {mobile && (
        <button
          className="os-mobile-scrim"
          aria-label="Close navigation"
          onClick={() => setMobile(false)}
        />
      )}
      <div className="os-main">
        <header className="os-topbar">
          <div className="os-breadcrumb">
            <Button
              variant="ghost"
              size="icon"
              className="os-mobile-menu"
              aria-label="Open navigation"
              onClick={() => setMobile(true)}
            >
              <Menu size={18} />
            </Button>
            <span>
              {navigation.find((n) => n.id === section)?.name || "Overview"}
            </span>
            {agentId && (
              <>
                <ChevronRight size={12} />
                <span>
                  {ui.agents.find((a) => a.id === agentId)?.name || "Employee"}
                </span>
              </>
            )}
          </div>
          <div className="os-topbar-actions">
            <DemoNote>Sample workspace</DemoNote>
            <button
              className="os-command-trigger"
              onClick={() => setCommand(true)}
              aria-label="Open command menu"
            >
              <Search size={15} />
              <kbd>⌘ K</kbd>
            </button>
            <span className="os-top-divider" />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className="os-notification-button"
                  aria-label="Notifications"
                >
                  <Bell size={17} />
                  {!notificationsRead && <i />}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="os-notifications" align="end">
                <div className="os-notification-heading">
                  <strong>Notifications</strong>
                  <button
                    onClick={() => {
                      setNotificationsRead(true);
                      ui.notify("All notifications marked as read.");
                    }}
                  >
                    Mark all read
                  </button>
                </div>
                {notificationsRead ? (
                  <div className="os-notification-empty">
                    <CheckCheck size={23} />
                    <strong>You’re all caught up</strong>
                    <p>New updates will appear here.</p>
                  </div>
                ) : (
                  <>
                    {ui.approvals
                      .filter((a) => a.status === "Pending")
                      .slice(0, 3)
                      .map((a) => (
                        <DropdownMenuItem
                          key={a.id}
                          onSelect={() => ui.setReview(a)}
                        >
                          <span className="os-notification-icon">
                            <ShieldCheck size={16} />
                          </span>
                          <span>
                            <strong>{a.title}</strong>
                            <small>Approval requested · {a.time}</small>
                          </span>
                          <i />
                        </DropdownMenuItem>
                      ))}
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
            <button
              className="os-profile-avatar os-top-profile"
              aria-label="Open profile settings"
              onClick={() => navigate("settings")}
            >
              JL
            </button>
          </div>
        </header>
        <main className="os-content" id="main-content">
          {section === "overview" ? (
            <OverviewPage navigate={navigate} />
          ) : section === "agents" ? (
            agentId ? (
              <AgentDetailPage id={agentId} />
            ) : (
              <AgentsPage base={base} />
            )
          ) : section === "workflows" ? (
            <WorkflowsPage />
          ) : section === "tasks" ? (
            <TasksPage />
          ) : section === "approvals" ? (
            <ApprovalsPage />
          ) : section === "integrations" ? (
            <IntegrationsPage />
          ) : section === "knowledge" ? (
            <KnowledgePage />
          ) : section === "activity" ? (
            <ActivityPage />
          ) : section === "billing" ? (
            <BillingPage />
          ) : section === "settings" ? (
            <SettingsPage />
          ) : (
            <OverviewPage navigate={navigate} />
          )}
          <footer className="os-content-footer">
            <span>
              <ShieldCheck size={12} /> Human oversight. By design.
            </span>
            <span>
              Auvantra <i /> All systems operational{" "}
              <span className="os-footer-demo">· Demo</span>
            </span>
          </footer>
        </main>
      </div>
      <Dialog open={command} onOpenChange={setCommand}>
        <DialogContent className="os-command-dialog">
          <DialogTitle className="sr-only">Command menu</DialogTitle>
          <DialogDescription className="sr-only">
            Search pages, employees, and quick actions.
          </DialogDescription>
          <Command label="Command menu">
            <div className="os-command-input">
              <Search size={18} />
              <Command.Input
                autoFocus
                placeholder="Where would you like to go?"
              />
              <kbd>ESC</kbd>
            </div>
            <Command.List>
              <Command.Empty>
                No results found. Try a page or employee name.
              </Command.Empty>
              <Command.Group heading="QUICK ACTIONS">
                <Command.Item
                  onSelect={() => {
                    setCommand(false);
                    ui.setWizard(true);
                  }}
                >
                  <Plus size={15} />
                  Create an agent<span>New employee</span>
                </Command.Item>
                <Command.Item
                  onSelect={() => {
                    setCommand(false);
                    ui.setNewTask(true);
                  }}
                >
                  <Zap size={15} />
                  Run a task<span>New task</span>
                </Command.Item>
              </Command.Group>
              <Command.Group heading="NAVIGATE">
                {navigation.map(({ id, name, icon: Icon }) => (
                  <Command.Item key={id} onSelect={() => navigate(id)}>
                    <Icon size={15} />
                    {name}
                    <ArrowUpRight size={13} className="os-push-right" />
                  </Command.Item>
                ))}
              </Command.Group>
              <Command.Group heading="EMPLOYEES">
                {ui.agents.map((a) => (
                  <Command.Item
                    key={a.id}
                    onSelect={() => {
                      router.push(base + "/agents/" + a.id);
                      setCommand(false);
                    }}
                  >
                    <AgentAvatar agent={a} size="xs" />
                    {a.name}
                    <span>{a.role}</span>
                  </Command.Item>
                ))}
              </Command.Group>
            </Command.List>
            <div className="os-command-footer">
              <span>
                <kbd>↑</kbd>
                <kbd>↓</kbd> navigate
              </span>
              <span>
                <kbd>↵</kbd> open
              </span>
              <span>
                <CommandIcon size={12} /> Auvantra command menu
              </span>
            </div>
          </Command>
        </DialogContent>
      </Dialog>
      <PreviewDialogs />
      {ui.notice && (
        <div className="os-toast" role="status" key={ui.notice.id}>
          <span>
            <Check size={14} />
          </span>
          {ui.notice.message}
          <button onClick={ui.dismiss} aria-label="Dismiss notification">
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
