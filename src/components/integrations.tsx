"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowRight,
  Blocks,
  Calculator,
  CalendarDays,
  Check,
  FileText,
  GitFork,
  HardDrive,
  Loader2,
  Mail,
  Megaphone,
  MessageSquare,
  Plug,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Unplug,
  X,
} from "lucide-react";
import type { IntegrationApp } from "@/lib/integrations";
import type { ApprovalMode } from "@/lib/integration-permissions";
import { AlexAvatar } from "./alex-avatar";

type Account = { id: string; slug: string; status: string; label?: string };
type Catalog = {
  apps: IntegrationApp[];
  total: number;
  plan?: string;
  applicationLimit?: number;
  connected: string[];
  accounts: Account[];
  agents: { id: string; name: string }[];
  permissions: { accountId: string; agentId: string; mode: ApprovalMode }[];
  confirmedSlug?: string | null;
};
const PAGE_SIZE = 5;
const modes: { value: ApprovalMode; label: string; description: string }[] = [
  {
    value: "read",
    label: "Read only",
    description: "Can read data. Cannot make changes.",
  },
  {
    value: "ask",
    label: "Ask before changes",
    description: "Can read data. Changes need your approval.",
  },
  {
    value: "allow",
    label: "Allow approved actions automatically",
    description: "Can run requested actions without further approval prompts.",
  },
  {
    value: "block",
    label: "No access",
    description: "Cannot read data or make changes.",
  },
];
const CATEGORY_ACRONYMS = new Set([
  "ai",
  "crm",
  "erp",
  "hr",
  "api",
  "sql",
  "cms",
  "sms",
  "seo",
  "lms",
  "bi",
  "it",
  "b2b",
  "ui",
  "ux",
  "iot",
  "ml",
  "hris",
  "pos",
]);

function formatCategoryLabel(raw: string): string {
  if (!raw || raw === "All") return "All";
  return raw
    .trim()
    .replace(/[_-]+/g, " ")
    .split(/\s+/)
    .map((word) => {
      const lower = word.toLowerCase();
      if (CATEGORY_ACRONYMS.has(lower)) return lower.toUpperCase();
      if (word === "&") return "&";
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

function CategoryIcon({ category }: { category: string }) {
  const key = category.toLowerCase();
  if (/^ai\b|agent|assistant|chatbot/.test(key)) return <Sparkles size={15} />;
  if (/account|finance|billing|payment|payroll/.test(key))
    return <Calculator size={15} />;
  if (/ads|marketing|growth|analytics/.test(key))
    return <Megaphone size={15} />;
  if (/communicat|chat|messag|email|support/.test(key))
    return <MessageSquare size={15} />;
  if (/content|doc|file|productiv|note|task/.test(key))
    return <FileText size={15} />;
  return <Blocks size={15} />;
}

function AppIcon({ app, slug }: { app?: IntegrationApp; slug: string }) {
  const identity = `${slug} ${app?.name || ""}`.toLowerCase();
  const Icon = /gmail|email|outlook/.test(identity)
    ? Mail
    : /github/.test(identity)
      ? GitFork
      : /drive|dropbox/.test(identity)
        ? HardDrive
        : /calendar/.test(identity)
          ? CalendarDays
          : Plug;
  return (
    <span className="integration-icon">
      <Icon size={18} />
      {app?.logo && /^https:\/\//.test(app.logo) && (
        <img
          src={app.logo}
          alt=""
          loading="lazy"
          onError={(e) => {
            e.currentTarget.style.display = "none";
          }}
        />
      )}
    </span>
  );
}
function accountMode(
  data: Catalog,
  accountId: string,
  agentId: string,
): ApprovalMode {
  return (
    data.permissions.find(
      (p) => p.accountId === accountId && p.agentId === agentId,
    )?.mode ??
    data.permissions.find((p) => p.accountId === accountId && p.agentId === "*")
      ?.mode ??
    "ask"
  );
}
export function Integrations() {
  const [data, setData] = useState<Catalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [view, setView] = useState<"connected" | "discover" | "permissions">(
    "discover",
  );
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [connecting, setConnecting] = useState("");
  const [managing, setManaging] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [notice, setNotice] = useState("");
  const accountTrigger = useRef<HTMLButtonElement | null>(null);
  const catalogRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (catalogRef.current) catalogRef.current.scrollTop = 0;
  }, [view, query, category]);
  const [selected, setSelected] = useState<Account | null>(null);
  const [draft, setDraft] = useState<Record<string, ApprovalMode>>({});
  const [dialogError, setDialogError] = useState("");
  const [success, setSuccess] = useState<{ name: string; slug: string } | null>(
    null,
  );
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!success) return;
    const timer = window.setTimeout(() => setSuccess(null), 6500);
    return () => window.clearTimeout(timer);
  }, [success]);
  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const url = new URL(window.location.href);
      const status = url.searchParams.get("status");
      const connectionId =
        status === "success"
          ? url.searchParams.get("connected_account_id")
          : null;
      const response = await fetch(
        `/api/integrations${connectionId ? `?connectionId=${encodeURIComponent(connectionId)}` : ""}`,
        { signal },
      );
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "Could not load integrations.");
      if (signal?.aborted) return;
      setData(result);
      setConfirming(!!connectionId && !result.confirmedSlug);
      if (connectionId && result.confirmedSlug) {
        const app = (result as Catalog).apps.find(
          (app) => app.slug === result.confirmedSlug,
        );
        if (app) setSuccess({ name: app.name, slug: app.slug });
      }
      if (status === "failed")
        setError(
          "The connection wasn't completed. Please try connecting again.",
        );
      if ((connectionId && result.confirmedSlug) || status === "failed") {
        url.searchParams.delete("status");
        url.searchParams.delete("connected_account_id");
        window.history.replaceState(
          window.history.state,
          "",
          url.pathname + url.search + url.hash,
        );
      }
    } catch (error) {
      if (!signal?.aborted)
        setError(
          error instanceof Error
            ? error.message
            : "Could not load integrations.",
        );
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  const categories = useMemo(
    () => [
      "All",
      ...[
        ...new Set(data?.apps.flatMap((app) => app.categories || []) || []),
      ].sort(),
    ],
    [data],
  );
  const filtered = useMemo(() => {
    const term = query.toLowerCase().trim();
    return [...(data?.apps || [])]
      .sort(
        (a, b) =>
          Number(data?.connected.includes(b.slug)) -
          Number(data?.connected.includes(a.slug)),
      )
      .filter(
        (app) =>
          (category === "All" ||
            (app.categories || []).includes(category)) &&
          (!term ||
            `${app.name} ${app.slug} ${app.description || ""}`
              .toLowerCase()
              .includes(term)),
      );
  }, [data, query, category]);
  async function connect(slug: string) {
    setConnecting(slug);
    setError("");
    try {
      const response = await fetch("/api/integrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "Could not start connection.");
      if (result.redirectUrl) window.location.assign(result.redirectUrl);
      else setConnecting("");
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "Could not start connection.",
      );
      setConnecting("");
    }
  }
  function openAccount(account: Account, trigger: HTMLButtonElement) {
    if (!data) return;
    accountTrigger.current = trigger;
    setSelected(account);
    setDraft(
      Object.fromEntries(
        (data.agents.length
          ? data.agents
          : [{ id: "*", name: "All AI employees" }]
        ).map((agent) => [agent.id, accountMode(data, account.id, agent.id)]),
      ),
    );
    setDialogError("");
    setDisconnecting(false);
  }
  async function updateAccount(
    method: "PATCH" | "DELETE",
    body: Record<string, string>,
  ) {
    const response = await fetch("/api/integrations", {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok)
      throw new Error(result.error || "Could not update account.");
  }
  const changes =
    data && selected
      ? Object.entries(draft).filter(
          ([agentId, mode]) => mode !== accountMode(data, selected.id, agentId),
        )
      : [];
  async function savePermissions() {
    if (!selected || managing || !changes.length) return;
    setManaging(true);
    setDialogError("");
    setNotice("");
    try {
      for (const [agentId, mode] of changes)
        await updateAccount("PATCH", { accountId: selected.id, agentId, mode });
      await load();
      setSelected(null);
      setNotice("Permissions saved.");
    } catch (error) {
      setDialogError(
        error instanceof Error ? error.message : "Could not save permissions.",
      );
    } finally {
      setManaging(false);
    }
  }
  async function disconnect() {
    if (!selected || managing) return;
    setManaging(true);
    setDialogError("");
    setNotice("");
    try {
      await updateAccount("DELETE", { accountId: selected.id });
      await load();
      setSelected(null);
      setDisconnecting(false);
      setNotice("Account disconnected.");
    } catch (error) {
      setDialogError(
        error instanceof Error
          ? error.message
          : "Could not disconnect account.",
      );
    } finally {
      setManaging(false);
    }
  }
  const selectedApp = data?.apps.find((app) => app.slug === selected?.slug);
  const selectedName = selectedApp?.name || selected?.slug || "app";
  const dialogAgents = data?.agents.length
    ? data.agents
    : [{ id: "*", name: "All AI employees" }];
  return (
    <section
      className={`integrations-page ${view === "discover" ? "integrations-page-discover" : ""}`}
      aria-labelledby="integrations-title"
    >
      <header className="integrations-heading">
        <div>
          <h1 id="integrations-title">Your tools, in one place.</h1>
          <p>Connect the apps your AI team uses to get work done.</p>
        </div>
        <div className="integrations-heading-meta">
          {data?.connected.length ? (
            <span className="integrations-connected-count">
              <span className="integrations-live-dot" aria-hidden="true" />
              <strong>{data.connected.length}</strong> connected
            </span>
          ) : null}
          <span className="integrations-marketplace">App directory</span>
        </div>
      </header>
      {data?.plan === "free" && (
        <p className="integrations-plan-banner" role="status">
          <span>
            Free plan: {data.connected.length} / {data.applicationLimit} connected
            app. Disconnect an app to switch, or{" "}
            <a href="/dashboard/billing">upgrade for more connections</a>.
          </span>
        </p>
      )}
      <nav className="integrations-views" aria-label="Integration views">
        {(
          [
            ["connected", "Connected apps"],
            ["discover", "Discover apps"],
            ["permissions", "Permissions"],
          ] as const
        ).map(([id, label]) => (
          <button
            type="button"
            key={id}
            aria-pressed={view === id}
            onClick={() => {
              setView(id);
              setNotice("");
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      {success && (
        <div className="integrations-success" role="status">
          <Check size={18} />
          <div>
            <strong>{success.name} connected!</strong>
            <p>Your account is ready to use.</p>
          </div>
          <button
            type="button"
            aria-label="Dismiss connection success"
            onClick={() => setSuccess(null)}
          >
            <X size={16} />
          </button>
        </div>
      )}
      {confirming && (
        <p className="integrations-confirming" role="status">
          <Loader2 size={14} className="w-spin" />
          Confirming your connection. Refresh in a moment to check its status.
        </p>
      )}
      {notice && (
        <p className="integrations-notice" role="status">
          <Check size={14} />
          {notice}
        </p>
      )}
      {error && (
        <div className="integrations-error" role="alert">
          {error}
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading || managing}
          >
            Retry
          </button>
        </div>
      )}
      {view === "discover" && (
        <div className="integrations-discover-toolbar">
          <label className="integrations-search">
            <Search size={17} />
            <input
              aria-label="Search integrations"
              placeholder="Search apps..."
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setVisible(PAGE_SIZE);
              }}
            />
          </label>
          <select
            className="integrations-category-select"
            aria-label="All integration categories"
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setVisible(PAGE_SIZE);
            }}
          >
            {categories.map((item) => (
              <option key={item} value={item}>
                {item === "All" ? "All categories" : formatCategoryLabel(item)}
              </option>
            ))}
          </select>
        </div>
      )}
      {view === "discover" && (
        <div className="market-categories" aria-label="Browse app categories">
          {categories.slice(0, 7).map((item) => (
            <button
              key={item}
              aria-pressed={category === item}
              onClick={() => {
                setCategory(item);
                setVisible(PAGE_SIZE);
              }}
            >
              <CategoryIcon category={item} />
              {item === "All" ? "All applications" : formatCategoryLabel(item)}
            </button>
          ))}
        </div>
      )}
      <div
        className="integrations-catalog"
        ref={catalogRef}
        tabIndex={0}
        role="region"
        aria-label={
          view === "discover"
            ? "Available integrations"
            : view === "permissions"
              ? "App permissions"
              : "Connected apps"
        }
      >
        <div className="integrations-list-heading">
          <h2>
            {view === "discover"
              ? "Discover apps"
              : view === "permissions"
                ? "App permissions"
                : "Your connected apps"}
          </h2>
          <button
            type="button"
            className="integrations-refresh"
            aria-label="Refresh integrations"
            disabled={loading || !!connecting || managing}
            onClick={() => void load()}
          >
            <RefreshCw size={12} className={loading ? "w-spin" : ""} />
            Refresh
          </button>
        </div>
        {loading && !data ? (
          <div className="integrations-empty" role="status">
            <Loader2 size={24} className="w-spin" />
            <p>Loading integrations…</p>
          </div>
        ) : view === "discover" ? (
          <>
            <div className="integrations-grid">
              {filtered.slice(visible - PAGE_SIZE, visible).map((app) => {
                const account = data?.accounts.find(
                  (account) => account.slug === app.slug,
                );
                const primaryCategory = app.categories?.[0]
                  ? formatCategoryLabel(app.categories[0])
                  : "";
                return (
                  <article
                    className={`integration-card ${account ? "is-connected" : ""}`}
                    key={app.slug}
                  >
                    <div className="integration-card-top">
                      <AppIcon app={app} slug={app.slug} />
                      {account ? (
                        <span className="integration-status">
                          <Check size={11} />
                          Connected
                        </span>
                      ) : primaryCategory ? (
                        <span className="integration-category-pill">
                          {primaryCategory}
                        </span>
                      ) : null}
                    </div>
                    <div className="integration-card-info">
                      <h3>{app.name}</h3>
                      <p
                        className="integration-card-desc"
                        title={app.description}
                      >
                        {app.description ||
                          `Connect ${app.name} to use with your AI team.`}
                      </p>
                    </div>
                    <button
                      type="button"
                      className={account ? "is-connected-btn" : "is-connect-btn"}
                      disabled={
                        (!account && app.noAuth) || !!connecting || managing
                      }
                      onClick={(event) =>
                        account
                          ? openAccount(account, event.currentTarget)
                          : void connect(app.slug)
                      }
                      aria-label={`${account ? "Manage" : "Connect"} ${app.name}`}
                    >
                      {connecting === app.slug ? (
                        <>
                          <Loader2 size={13} className="w-spin" />
                          Connecting…
                        </>
                      ) : account ? (
                        "Manage"
                      ) : app.noAuth ? (
                        "No connection required"
                      ) : (
                        "Connect"
                      )}
                    </button>
                  </article>
                );
              })}
            </div>
            {!filtered.length && data && (
              <div className="integrations-empty">
                <Search size={24} />
                <h2>No integrations found</h2>
                <p>Try another search or category.</p>
              </div>
            )}
            {filtered.length > PAGE_SIZE && (
              <div className="market-pagination">
                <button
                  disabled={visible <= PAGE_SIZE}
                  onClick={() =>
                    setVisible((v) => Math.max(PAGE_SIZE, v - PAGE_SIZE))
                  }
                >
                  Previous
                </button>
                <span>
                  Page {Math.ceil(visible / PAGE_SIZE)} of{" "}
                  {Math.ceil(filtered.length / PAGE_SIZE)}
                </span>
                <button
                  disabled={visible >= filtered.length}
                  onClick={() => setVisible((v) => v + PAGE_SIZE)}
                >
                  Next
                </button>
              </div>
            )}
          </>
        ) : data && data.accounts.length > 0 ? (
          <>
            {view === "permissions" && (
              <p className="integrations-permissions-intro">
                <ShieldCheck size={15} />
                Choose an app to set access for each AI employee. Changes are
                saved only when you select Save permissions.
              </p>
            )}
            <div className="integration-account-list">
              {data.accounts.map((account) => {
                const app = data.apps.find((app) => app.slug === account.slug);
                const name = app?.name || account.slug;
                return (
                  <article
                    className="integration-connected-row"
                    key={account.id}
                    aria-label={`${name} connected account`}
                  >
                    <div className="integration-card-info">
                      <AppIcon app={app} slug={account.slug} />
                      <div>
                        <h3>{name}</h3>
                        <p title={account.label || account.id}>
                          {account.label || `${name} account connected`}
                        </p>
                      </div>
                    </div>
                    <div className="integration-row-actions">
                      <span className="integration-status">
                        <Check size={11} />
                        Active
                      </span>
                      <button
                        type="button"
                        aria-label={`Manage ${name} account ${account.id}`}
                        onClick={(event) =>
                          openAccount(account, event.currentTarget)
                        }
                      >
                        {view === "permissions" ? "Edit permissions" : "Manage"}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </>
        ) : (
          data && (
            <div className="integrations-empty integration-accounts-empty">
              <span className="integration-empty-icon">
                <Plug size={24} />
              </span>
              <h2>No apps connected yet</h2>
              <p>
                Connect your first app to start working with your AI employees.
              </p>
              <button type="button" onClick={() => setView("discover")}>
                Discover apps <ArrowRight size={14} />
              </button>
            </div>
          )
        )}
      </div>
      <Dialog.Root
        open={!!selected}
        onOpenChange={(open) => {
          if (!open && !managing) {
            setSelected(null);
            setDialogError("");
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="integration-dialog-overlay" />
          <Dialog.Content
            className="integration-manage-dialog"
            aria-describedby="integration-dialog-description"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (accountTrigger.current?.isConnected)
                accountTrigger.current.focus();
            }}
            onEscapeKeyDown={(e) => {
              if (managing) e.preventDefault();
            }}
            onPointerDownOutside={(e) => {
              if (managing) e.preventDefault();
            }}
          >
            <div className="integration-dialog-heading">
              <AppIcon app={selectedApp} slug={selected?.slug || ""} />
              <div>
                <Dialog.Title>Manage {selectedName}</Dialog.Title>
                <Dialog.Description id="integration-dialog-description">
                  Connected account settings
                </Dialog.Description>
              </div>
              <span className="integration-status">Connected</span>
              <Dialog.Close
                className="integration-dialog-close"
                aria-label="Close account settings"
                disabled={managing}
              >
                <X size={15} />
              </Dialog.Close>
            </div>
            <div className="integration-dialog-body">
              <p className="integration-field-caption">Connected account</p>
              <div className="integration-account-detail">
                <strong>{selected?.label || selectedName}</strong>
                <span>
                  {selected?.label ? "Connected account" : "Connection ID"}
                </span>
                <small>{selected?.id}</small>
              </div>
              <p className="integration-field-caption">Agent permissions</p>
              <div className="integration-agent-permissions">
                {dialogAgents.map((agent) => (
                  <fieldset
                    key={agent.id}
                    className="integration-agent-card"
                    disabled={managing}
                  >
                    <legend className="integration-agent-legend">
                      <AlexAvatar size={18} name={agent.name} />
                      {agent.name}
                    </legend>
                    {modes.map((mode) => (
                      <label key={mode.value} title={mode.description}>
                        <input
                          type="radio"
                          name={`permission-${agent.id}`}
                          value={mode.value}
                          checked={draft[agent.id] === mode.value}
                          onChange={() =>
                            setDraft((current) => ({
                              ...current,
                              [agent.id]: mode.value,
                            }))
                          }
                        />
                        <span>{mode.label}</span>
                      </label>
                    ))}
                  </fieldset>
                ))}
              </div>
              {dialogError && (
                <p className="integration-dialog-error" role="alert">
                  {dialogError}
                </p>
              )}
            </div>
            <div className="integration-dialog-footer">
              {disconnecting ? (
                <div className="integration-disconnect-confirm">
                  <div>
                    <strong>Disconnect {selectedName}?</strong>
                    <p>Your AI employees will lose access to this account.</p>
                  </div>
                  <div>
                    <button
                      type="button"
                      disabled={managing}
                      onClick={() => setDisconnecting(false)}
                    >
                      Cancel
                    </button>
                    <button
                      className="integration-disconnect"
                      type="button"
                      disabled={managing}
                      onClick={() => void disconnect()}
                    >
                      {managing ? (
                        <Loader2 size={14} className="w-spin" />
                      ) : null}
                      Disconnect account
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <button
                    className="integration-save"
                    type="button"
                    disabled={managing || !changes.length}
                    onClick={() => void savePermissions()}
                  >
                    {managing ? (
                      <>
                        <Loader2 size={14} className="w-spin" />
                        Saving…
                      </>
                    ) : (
                      "Save permissions"
                    )}
                  </button>
                  <button
                    className="integration-disconnect"
                    type="button"
                    disabled={managing}
                    onClick={() => setDisconnecting(true)}
                  >
                    Disconnect
                  </button>
                </>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}
