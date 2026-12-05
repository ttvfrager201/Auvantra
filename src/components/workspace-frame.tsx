"use client";
import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  House,
  MessageSquare,
  Users,
  Plug,
  Layers3,
  Workflow,
  Settings,
  CreditCard,
  Menu,
  Moon,
  Sun,
  LogOut,
  ChevronDown,
} from "lucide-react";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { BrandLogo } from "./brand-logo";
import type { Viewer } from "@/lib/types";
import styles from "./workspace-frame.module.css";
const destinations = [
  ["overview", "Workspace", House, "/dashboard"],
  ["chat", "Talk to Alex", MessageSquare, "/dashboard/chat"],
  ["agents", "Employees", Users, "/dashboard/agents"],
  ["workflows", "Work & activity", Layers3, "/dashboard/workflows"],
  ["automations", "Automations", Workflow, "/dashboard/automations"],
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
  const [dark, setDark] = useState(false);
  useEffect(() => {
    try {
      setDark(localStorage.getItem("agentos-theme") === "dark");
    } catch {}
  }, []);
  useEffect(() => {
    document.documentElement.dataset.agentosTheme = dark ? "dark" : "light";
    return () => {
      delete document.documentElement.dataset.agentosTheme;
    };
  }, [dark]);
  function theme() {
    setDark((v) => {
      try {
        localStorage.setItem("agentos-theme", v ? "light" : "dark");
      } catch {}
      return !v;
    });
  }
  return (
    <div
      className={`agentos app-shell week-two final-dashboard aurora ${styles.workspace}`}
      data-theme={dark ? "dark" : "light"}
    >
      <a className="ao-skip" href="#workspace-main">
        Skip to workspace
      </a>
      <header className={styles.navigation}>
        <Link
          className={styles.brand}
          href="/dashboard"
          aria-label="Auvantra workspace"
        >
          <BrandLogo size={32} />
          <span>AUVANTRA</span>
        </Link>
        <nav className={styles.links} aria-label="Workspace navigation">
          {destinations.map(([id, label, Icon, href]) => (
            <Link
              key={id}
              href={href}
              aria-current={section === id ? "page" : undefined}
              title={label}
            >
              <Icon size={16} />
              <span>{label}</span>
              {id === "workflows" && badge}
            </Link>
          ))}
        </nav>
        <div className={styles.utilities}>
          <button
            className={styles.icon}
            onClick={theme}
            aria-label={dark ? "Use light theme" : "Use dark theme"}
          >
            {dark ? <Sun size={18} /> : <Moon size={18} />}
          </button>
          <Dropdown.Root>
            <Dropdown.Trigger
              className={styles.account}
              aria-label="Workspace and account menu"
            >
              <span>{viewer.name.slice(0, 1)}</span>
              <ChevronDown size={13} />
            </Dropdown.Trigger>
            <Dropdown.Portal>
              <Dropdown.Content className="au-menu" align="end" sideOffset={12}>
                <Dropdown.Label className="au-menu-label">
                  <strong>{business || "Your workspace"}</strong>
                  <small>{viewer.name}</small>
                </Dropdown.Label>
                {viewer.role === "owner" && (
                  <>
                    <Dropdown.Item asChild>
                      <Link href="/dashboard/settings">
                        <Settings size={16} />
                        Settings
                      </Link>
                    </Dropdown.Item>
                    <Dropdown.Item asChild>
                      <Link href="/dashboard/billing">
                        <CreditCard size={16} />
                        Billing & usage
                      </Link>
                    </Dropdown.Item>
                  </>
                )}
                <Dropdown.Separator className="au-menu-separator" />
                <Dropdown.Item disabled={busy} onSelect={onLogout}>
                  <LogOut size={16} />
                  Sign out
                </Dropdown.Item>
              </Dropdown.Content>
            </Dropdown.Portal>
          </Dropdown.Root>
          <Dropdown.Root>
            <Dropdown.Trigger
              className={`${styles.icon} ${styles.mobile}`}
              aria-label="Open navigation"
            >
              <Menu size={21} />
            </Dropdown.Trigger>
            <Dropdown.Portal>
              <Dropdown.Content
                className="au-menu au-mobile-menu"
                align="end"
                sideOffset={12}
              >
                {destinations.map(([id, label, Icon, href]) => (
                  <Dropdown.Item asChild key={id}>
                    <Link
                      href={href}
                      aria-current={section === id ? "page" : undefined}
                    >
                      <Icon size={18} />
                      {label}
                    </Link>
                  </Dropdown.Item>
                ))}
              </Dropdown.Content>
            </Dropdown.Portal>
          </Dropdown.Root>
        </div>
      </header>
      <div className={`ao-content ${styles.surface}`}>{children}</div>
    </div>
  );
}
