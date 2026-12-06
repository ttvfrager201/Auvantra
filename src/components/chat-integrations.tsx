"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowLeft,
  Check,
  ExternalLink,
  Loader2,
  Plug,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import type { ChatApp } from "@/lib/chat-apps";
import type { IntegrationApp } from "@/lib/integrations";

type Catalog = { apps: IntegrationApp[]; connected: string[]; total: number };
type Attempt = {
  slug: string;
  name: string;
  id: string;
  url: string;
  expires: number;
};
export function ChatIntegrations({
  open,
  onOpenChange,
  initialApp,
  onConnected,
  attachedSlugs = [],
  onToggleContext,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialApp: ChatApp | null;
  onConnected: (slug: string, name: string) => void;
  attachedSlugs?: string[];
  onToggleContext?: (app: { slug: string; name: string; logo?: string }) => void;
}) {
  const [data, setData] = useState<Catalog | null>(null);
  const [selected, setSelected] = useState<ChatApp | null>(initialApp);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [success, setSuccess] = useState("");
  const popup = useRef<Window | null>(null);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (open) {
      setSelected(initialApp);
      setQuery("");
      setSuccess("");
    }
  }, [open, initialApp]);
  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/integrations", { signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not load apps.");
      if (!signal?.aborted) setData(result);
    } catch (e) {
      if (!signal?.aborted)
        setError(e instanceof Error ? e.message : "Could not load apps.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [open, load]);
  useEffect(() => {
    if (!attempt) return;
    const controller = new AbortController();
    let checking = false;
    async function check() {
      if (checking || controller.signal.aborted) return;
      if (Date.now() > attempt!.expires) {
        setAttempt(null);
        setError(
          "The connection check timed out. Reopen this app to check its status or try again.",
        );
        return;
      }
      checking = true;
      try {
        const response = await fetch(
          `/api/integrations?statusOnly=1&connectionId=${encodeURIComponent(attempt!.id)}`,
          { signal: controller.signal },
        );
        const status = await response.json();
        if (!response.ok)
          throw new Error(status.error || "Could not check connection status.");
        if (status.confirmedSlug === attempt!.slug) {
          setData((data) =>
            data ? { ...data, connected: status.connected } : data,
          );
          setSuccess(`${attempt!.name} connected!`);
          setAttempt(null);
          setError("");
          onConnected(attempt!.slug, attempt!.name);
          try {
            popup.current?.close();
          } catch {
            /* OAuth windows may detach their opener. */
          }
        }
      } catch (e) {
        if (!controller.signal.aborted)
          setError(
            e instanceof Error
              ? e.message
              : "Could not check connection status.",
          );
      } finally {
        checking = false;
      }
    }
    const returned = (event: MessageEvent) => {
      if (
        event.origin === window.location.origin &&
        event.source === popup.current &&
        event.data?.type === "agentos:connection-returned"
      )
        void check();
    };
    const refresh = () => void check();
    window.addEventListener("message", returned);
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(() => void check(), 2500);
    void check();
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("message", returned);
      window.removeEventListener("focus", refresh);
    };
  }, [attempt, onConnected]);

  async function connect(app: ChatApp) {
    if (busy.current) return;
    busy.current = true;
    setStarting(true);
    setError("");
    setSuccess("");
    // Open synchronously from the click so browser popup blockers allow OAuth.
    const authWindow = window.open(
      "about:blank",
      "_blank",
      "popup,width=560,height=740",
    );
    popup.current = authWindow;
    try {
      if (authWindow) {
        authWindow.document.title = `Connect ${app.name}`;
        authWindow.document.body.textContent =
          "Preparing your secure connection…";
      }
      const response = await fetch("/api/integrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: app.slug, source: "chat" }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "Could not connect this app.");
      if (
        !result.redirectUrl ||
        !result.connectionId ||
        new URL(result.redirectUrl).protocol !== "https:"
      )
        throw new Error(
          "No secure authorization link was returned. Please retry.",
        );
      if (mounted.current)
        setAttempt({
          slug: app.slug,
          name: app.name,
          id: result.connectionId,
          url: result.redirectUrl,
          expires: Date.now() + 5 * 60 * 1000,
        });
      if (authWindow && !authWindow.closed)
        authWindow.location.replace(result.redirectUrl);
    } catch (e) {
      authWindow?.close();
      if (mounted.current)
        setError(
          e instanceof Error ? e.message : "Could not connect this app.",
        );
    } finally {
      busy.current = false;
      if (mounted.current) setStarting(false);
    }
  }
  const connected =
    selected && (data?.connected.includes(selected.slug) ?? selected.connected);
  const matches =
    data?.apps.filter((app) =>
      `${app.name} ${app.description}`
        .toLowerCase()
        .includes(query.toLowerCase().trim()),
    ) || [];
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="chat-app-overlay" />
        <Dialog.Content className="chat-app-dialog">
          <header className="chat-app-dialog-header">
            <span className="chat-app-dialog-icon">
              <Plug size={20} />
            </span>
            <div>
              <Dialog.Title>
                {selected ? selected.name : "Apps & connections"}
              </Dialog.Title>
              <Dialog.Description>
                {selected
                  ? "Connect this app without leaving your conversation."
                  : "Discover apps for your workflow and connect them here."}
              </Dialog.Description>
            </div>
            <Dialog.Close
              className="chat-app-close"
              aria-label="Close app connections"
            >
              <X size={18} />
            </Dialog.Close>
          </header>
          {selected ? (
            <div className="chat-app-detail">
              <button
                type="button"
                className="chat-app-back"
                onClick={() => setSelected(null)}
              >
                <ArrowLeft size={14} /> All apps
              </button>
              <div className="chat-app-detail-heading">
                <AppLogo logo={selected.logo} />
                <div>
                  <h3>{selected.name}</h3>
                  <span>{selected.tools.toLocaleString()} available tools</span>
                </div>
              </div>
              <p>{selected.reason || selected.description}</p>
              {selected.reason && (
                <p className="chat-app-description">{selected.description}</p>
              )}
              <p className="chat-app-privacy">
                <ShieldCheck size={16} /> This connection is private to your
                account in this workspace. Review permissions on the next
                screen.
              </p>
              {connected ? (
                <div className="chat-app-connected-stack">
                  <div className="chat-app-connected" role="status">
                    <Check size={20} />{" "}
                    {success || `${selected.name} is connected`}
                  </div>
                  {onToggleContext && (
                    <button
                      type="button"
                      className={`chat-app-use-btn ${
                        attachedSlugs.includes(selected.slug)
                          ? "is-attached"
                          : ""
                      }`}
                      onClick={() => {
                        onToggleContext({
                          slug: selected.slug,
                          name: selected.name,
                          logo: selected.logo,
                        });
                        onOpenChange(false);
                      }}
                    >
                      {attachedSlugs.includes(selected.slug)
                        ? `Attached ${selected.name} as context`
                        : `Use ${selected.name} as app context`}
                    </button>
                  )}
                </div>
              ) : selected.noAuth ? (
                <div className="chat-app-connected-stack">
                  <p className="chat-app-connected">
                    This app needs no account connection.
                  </p>
                  {onToggleContext && (
                    <button
                      type="button"
                      className={`chat-app-use-btn ${
                        attachedSlugs.includes(selected.slug)
                          ? "is-attached"
                          : ""
                      }`}
                      onClick={() => {
                        onToggleContext({
                          slug: selected.slug,
                          name: selected.name,
                          logo: selected.logo,
                        });
                        onOpenChange(false);
                      }}
                    >
                      {attachedSlugs.includes(selected.slug)
                        ? `Attached ${selected.name} as context`
                        : `Use ${selected.name} as app context`}
                    </button>
                  )}
                </div>
              ) : (
                <button
                  className="chat-app-connect"
                  type="button"
                  disabled={starting || !!attempt || loading || !data}
                  onClick={() => void connect(selected)}
                >
                  {starting ? (
                    <>
                      <Loader2 size={16} className="w-spin" /> Preparing…
                    </>
                  ) : attempt ? (
                    <>
                      <Loader2 size={16} className="w-spin" /> Waiting for
                      authorization…
                    </>
                  ) : (
                    <>
                      Connect {selected.name} <ExternalLink size={15} />
                    </>
                  )}
                </button>
              )}
            </div>
          ) : (
            <>
              <label className="chat-app-search">
                <Search size={16} />
                <input
                  aria-label="Search chat apps"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search apps…"
                />
              </label>
              <div
                className="chat-app-list"
                tabIndex={0}
                aria-label="App catalog"
              >
                {loading && !data ? (
                  <p role="status">
                    <Loader2 size={18} className="w-spin" /> Loading apps…
                  </p>
                ) : (
                  matches.slice(0, 60).map((app) => (
                    <button
                      type="button"
                      key={app.slug}
                      onClick={() =>
                        setSelected({
                          slug: app.slug,
                          name: app.name,
                          description: app.description,
                          logo: app.logo,
                          tools: app.tools,
                          noAuth: app.noAuth,
                          reason: "",
                          connected: !!data?.connected.includes(app.slug),
                        })
                      }
                    >
                      <AppLogo logo={app.logo} />
                      <span>
                        <strong>{app.name}</strong>
                        <small>{app.description}</small>
                      </span>
                      {data?.connected.includes(app.slug) ? (
                        <Check size={16} />
                      ) : (
                        <Plug size={16} />
                      )}
                    </button>
                  ))
                )}
                {!loading && data && matches.length === 0 && (
                  <p>No apps found. Try another search.</p>
                )}
              </div>
              {data && (
                <p className="chat-app-count">
                  {data.total.toLocaleString()} apps available ·{" "}
                  {data.connected.length} connected
                  {matches.length > 60 ? " · Search to find more apps" : ""}
                </p>
              )}
            </>
          )}
          {attempt && !connected && (
            <div className="chat-app-waiting" role="status">
              <p>
                Finish connecting in the authorization window. Your chat will
                update automatically.
              </p>
              <a href={attempt.url} target="_blank" rel="noopener noreferrer">
                Open authorization window <ExternalLink size={12} />
              </a>
              <button
                type="button"
                onClick={() => {
                  setAttempt(null);
                  popup.current?.close();
                }}
              >
                Cancel
              </button>
            </div>
          )}
          {success && !selected && (
            <p className="chat-app-connected" role="status">
              <Check size={18} /> {success}
            </p>
          )}
          {error && (
            <div className="chat-app-error" role="alert">
              {error}
              {!attempt && (
                <button type="button" onClick={() => void load()}>
                  Retry loading apps
                </button>
              )}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function AppLogo({ logo }: { logo: string }) {
  return (
    <span className="chat-app-logo">
      <Plug size={20} />
      {logo.startsWith("https://") && (
        <img
          src={logo}
          alt=""
          loading="lazy"
          onError={(event) => {
            event.currentTarget.style.display = "none";
          }}
        />
      )}
    </span>
  );
}
