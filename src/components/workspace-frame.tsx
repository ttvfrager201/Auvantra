"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  House,
  MessageSquare,
  Users,
  Plug,
  Layers3,
  Settings,
  CreditCard,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  X,
  Moon,
  Sun,
  LogOut,
  ChevronDown,
} from "lucide-react";
import { BrandLogo } from "./brand-logo";
import type { Viewer } from "@/lib/types";
const work = [
  ["overview", "Workspace", House, "/dashboard"],
  ["chat", "Talk to Alex", MessageSquare, "/dashboard/chat"],
  ["agents", "Employees", Users, "/dashboard/agents"],
  ["workflows", "Work & activity", Layers3, "/dashboard/workflows"],
  ["integrations", "Connected apps", Plug, "/dashboard/integrations"],
] as const;
export function WorkspaceFrame({
  children,
  viewer,
  section,
  business,
  onLogout,
  busy,
  badge,
}: {
  children: ReactNode;
  viewer: Viewer;
  section: string;
  business: string;
  onLogout: () => void;
  busy: boolean;
  badge?: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false),
    [mobile, setMobile] = useState(false),
    [dark, setDark] = useState(false);
  const menu = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem("agentos-sidebar") === "collapsed");
      setDark(localStorage.getItem("agentos-theme") === "dark");
    } catch {}
  }, []);
  useEffect(() => {
    setMobile(false);
  }, [section]);
  useEffect(() => {
    if (!mobile) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    sidebar.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMobile(false);
        menu.current?.focus();
      }
      if (e.key === "Tab") {
        const items =
          sidebar.current?.querySelectorAll<HTMLElement>("a,button");
        if (!items?.length) return;
        const first = items[0],
          last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [mobile]);
  useEffect(() => {
    document.documentElement.dataset.agentosTheme = dark ? "dark" : "light";
    return () => {
      delete document.documentElement.dataset.agentosTheme;
    };
  }, [dark]);
  useEffect(() => {
    const media = window.matchMedia("(min-width:701px)");
    const resize = () => {
      if (media.matches) setMobile(false);
    };
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);
  function theme() {
    setDark((v) => {
      try {
        localStorage.setItem("agentos-theme", v ? "light" : "dark");
      } catch {}
      return !v;
    });
  }
  const nav = [
    ...work,
    ...(viewer.role === "owner"
      ? ([
          ["billing", "Billing & usage", CreditCard, "/dashboard/billing"],
          ["settings", "Settings", Settings, "/dashboard/settings"],
        ] as const)
      : []),
  ];
  return (
    <div
      className={`agentos app-shell week-two final-dashboard ${collapsed ? "is-collapsed" : ""} ${mobile ? "menu-open" : ""}`}
      data-theme={dark ? "dark" : "light"}
    >
      <a className="ao-skip" href="#workspace-main">
        Skip to workspace
      </a>
      {mobile && (
        <button
          className="ao-scrim"
          aria-label="Close navigation"
          onClick={() => {
            setMobile(false);
            menu.current?.focus();
          }}
        />
      )}
      <aside
        className="ao-sidebar"
        ref={sidebar}
        id="workspace-navigation"
        aria-label="Workspace navigation"
      >
        <div className="ao-brand-row">
          <Link
            href="/dashboard"
            aria-label="AUVANTRA home"
            className="ao-brand"
          >
            <BrandLogo size={38} />
            <span>AUVANTRA</span>
          </Link>
          <button
            className="ao-mobile-close"
            aria-label="Close navigation"
            onClick={() => {
              setMobile(false);
              menu.current?.focus();
            }}
          >
            <X size={19} />
          </button>
        </div>
        <div className="ao-workspace">
          <span>{(business || "Workspace").slice(0, 1).toUpperCase()}</span>
          <div>
            <strong>{business || "Your workspace"}</strong>
            <small>
              {viewer.role === "owner"
                ? "Personal workspace"
                : "Team workspace"}
            </small>
          </div>
        </div>
        <nav>
          {nav.map(([id, label, Icon, href], i) => (
            <div key={id}>
              {i === 5 && <p className="ao-nav-caption">Manage</p>}
              <Link
                href={href}
                title={label}
                aria-label={label}
                aria-current={section === id ? "page" : undefined}
                className={section === id ? "is-active" : ""}
              >
                <Icon size={19} />
                <span>{label}</span>
                {id === "workflows" && badge}
              </Link>
            </div>
          ))}
        </nav>
        <div className="ao-sidebar-foot">
          <button
            className="ao-theme-button"
            onClick={theme}
            title={dark ? "Use light theme" : "Use dark theme"}
            aria-label={dark ? "Use light theme" : "Use dark theme"}
          >
            {dark ? <Sun size={18} /> : <Moon size={18} />}
            <span>{dark ? "Light appearance" : "Dark appearance"}</span>
          </button>
          <button
            className="ao-collapse"
            onClick={() =>
              setCollapsed((v) => {
                try {
                  localStorage.setItem(
                    "agentos-sidebar",
                    v ? "expanded" : "collapsed",
                  );
                } catch {}
                return !v;
              })
            }
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? (
              <PanelLeftOpen size={18} />
            ) : (
              <PanelLeftClose size={18} />
            )}
            <span>Collapse sidebar</span>
          </button>
          <div className="ao-account">
            <span className="ao-avatar">{viewer.name.slice(0, 1)}</span>
            <div>
              <strong>{viewer.name}</strong>
              <small>
                {viewer.role === "owner" ? "Workspace owner" : "Member"}
              </small>
            </div>
            <button
              onClick={onLogout}
              disabled={busy}
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut size={17} />
            </button>
          </div>
        </div>
      </aside>
      <div className="ao-content" inert={mobile || undefined}>
        <header className="ao-topbar">
          <button
            ref={menu}
            className="ao-menu"
            aria-label="Open navigation"
            aria-expanded={mobile}
            aria-controls="workspace-navigation"
            onClick={() => setMobile(true)}
          >
            <Menu size={21} />
          </button>
          <div>
            <span>{business || "Workspace"}</span>
            <ChevronDown size={12} />
            <strong>
              {nav.find(([id]) => id === section)?.[1] || "Employee profile"}
            </strong>
          </div>
          <button
            className="ao-top-theme"
            onClick={theme}
            aria-label={dark ? "Use light theme" : "Use dark theme"}
          >
            {dark ? <Sun size={17} /> : <Moon size={17} />}
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}
