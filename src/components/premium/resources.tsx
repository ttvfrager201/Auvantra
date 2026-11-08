"use client";
import { useRef, useState } from "react";
import {
  Activity,
  ArrowDownToLine,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock3,
  CloudUpload,
  ExternalLink,
  FileText,
  Folder,
  Link as LinkIcon,
  MoreHorizontal,
  Plus,
  Search,
  ShieldCheck,
  Unplug,
  Upload,
  X,
} from "lucide-react";
import { activity, documents } from "@/lib/ui/mock-data";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useUI } from "./state";
import {
  AgentAvatar,
  AppIcon,
  Button,
  Empty,
  FilterSelect,
  PageHeading,
  Panel,
  SearchField,
  Status,
  Tabs,
} from "./shared";
export function IntegrationsPage() {
  const ui = useUI();
  const [search, setSearch] = useState(""),
    [category, setCategory] = useState("All apps"),
    [busy, setBusy] = useState<string | null>(null);
  const categories = [
    "All apps",
    "Connected",
    "Communication",
    "Productivity",
    "CRM",
    "Commerce",
    "Development",
    "Finance",
  ];
  const items = ui.integrations.filter(
    (i) =>
      (i.name + " " + i.description)
        .toLowerCase()
        .includes(search.toLowerCase()) &&
      (category === "All apps" ||
        (category === "Connected" && i.connected) ||
        i.category === category),
  );
  function connect(id: string) {
    if (busy) return;
    setBusy(id);
    setTimeout(() => {
      ui.setIntegrations((old) =>
        old.map((i) =>
          i.id === id
            ? {
                ...i,
                connected: !i.connected,
                account: i.connected ? "" : "Acme Studio · Demo",
              }
            : i,
        ),
      );
      setBusy(null);
      ui.notify(
        "Connection state updated in this preview. No external account was accessed.",
      );
    }, 450);
  }
  return (
    <>
      <PageHeading
        title="Integrations"
        description="Your favorite tools. A more connected workforce."
        actions={
          <span className="os-caption">
            <span className="os-connected-dot" />
            {ui.integrations.filter((i) => i.connected).length} apps connected
          </span>
        }
      />
      <div className="os-integrations-layout">
        <aside className="os-category-nav">
          <span className="os-nav-label">DIRECTORY</span>
          {categories.map((c) => (
            <button
              key={c}
              className={c === category ? "is-active" : ""}
              onClick={() => setCategory(c)}
            >
              {c}
              <span>
                {c === "All apps"
                  ? ui.integrations.length
                  : c === "Connected"
                    ? ui.integrations.filter((i) => i.connected).length
                    : ui.integrations.filter((i) => i.category === c).length}
              </span>
            </button>
          ))}
          <div>
            <ShieldCheck size={17} />
            <strong>Connected with care.</strong>
            <p>
              Your workforce only uses the tools and permissions you choose.
            </p>
          </div>
        </aside>
        <div className="os-integration-results">
          <div className="os-page-toolbar">
            <SearchField
              value={search}
              onChange={setSearch}
              placeholder="Search integrations…"
            />
            <span className="os-caption">{items.length} applications</span>
          </div>
          <div className="os-integrations-grid">
            {items.map((i) => (
              <article className="os-integration-card" key={i.id}>
                <div className="os-integration-card-top">
                  <AppIcon app={i.id} />
                  {i.connected ? (
                    <span className="os-connected-label">
                      <Check size={11} />
                      Connected
                    </span>
                  ) : (
                    <span className="os-integration-category">
                      {i.category}
                    </span>
                  )}
                </div>
                <h2>{i.name}</h2>
                <p>{i.description}</p>
                <div className="os-integration-card-footer">
                  <span>{i.connected ? i.account : i.category}</span>
                  <Button
                    variant={i.connected ? "ghost" : "secondary"}
                    size="sm"
                    disabled={busy === i.id}
                    onClick={() => connect(i.id)}
                  >
                    {busy === i.id
                      ? "Updating…"
                      : i.connected
                        ? "Disconnect"
                        : "Connect"}
                    {i.connected ? <Unplug size={12} /> : <Plus size={12} />}
                  </Button>
                </div>
              </article>
            ))}
          </div>
          {items.length === 0 && (
            <Panel>
              <Empty
                title="No matching integrations"
                action={
                  <Button
                    onClick={() => {
                      setSearch("");
                      setCategory("All apps");
                    }}
                  >
                    Clear filters
                  </Button>
                }
              />
            </Panel>
          )}
          <div className="os-page-callout">
            <LinkIcon size={14} />
            <p>
              These are visual connection previews. OAuth and external API
              access are not enabled.
            </p>
          </div>
        </div>
      </div>
    </>
  );
}
export function KnowledgePage() {
  const ui = useUI();
  const [tab, setTab] = useState("Documents"),
    [search, setSearch] = useState(""),
    [upload, setUpload] = useState(false),
    [selected, setSelected] = useState<(typeof documents)[number] | null>(null),
    [instructions, setInstructions] = useState(
      "We help ambitious service businesses do their best work.\n\nVoice: clear, helpful, and thoughtful. Use plain language.\n\nBusiness hours: Monday–Friday, 9:00 AM–5:00 PM UTC.\n\nNever promise availability, change pricing, or send an external message without human approval.",
    );
  const fileInput = useRef<HTMLInputElement>(null);
  const docs = ui.docs.filter((d) =>
    d.name.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <>
      <PageHeading
        title="Knowledge"
        description="Shared context for a workforce that understands your business."
        actions={
          <Button variant="default" onClick={() => setUpload(true)}>
            <Plus size={14} />
            Add knowledge
          </Button>
        }
      />
      <div className="os-knowledge-stats">
        <div>
          <span>
            <FileText size={16} />
          </span>
          <strong>
            {ui.docs.length}
            <small>Documents</small>
          </strong>
        </div>
        <div>
          <span>
            <LinkIcon size={16} />
          </span>
          <strong>
            3<small>Knowledge sources</small>
          </strong>
        </div>
        <div>
          <span>
            <CheckCircle2 size={16} />
          </span>
          <strong>
            All up to date<small>Sample knowledge status</small>
          </strong>
        </div>
      </div>
      <Panel>
        <div className="os-list-topbar">
          <Tabs
            items={["Documents", "Business instructions", "Sources"]}
            value={tab}
            onChange={setTab}
          />
          {tab === "Documents" && (
            <SearchField
              value={search}
              onChange={setSearch}
              placeholder="Search knowledge…"
            />
          )}
        </div>
        {tab === "Documents" ? (
          docs.length ? (
            <div className="os-table-scroll">
              <table className="os-table os-doc-table">
                <thead>
                  <tr>
                    <th>Document name</th>
                    <th>Source</th>
                    <th>Status</th>
                    <th>Size</th>
                    <th>Updated</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {docs.map((d) => (
                    <tr key={d.id} onClick={() => setSelected(d)}>
                      <td>
                        <button
                          className="os-document-name"
                          onClick={() => setSelected(d)}
                        >
                          <span>
                            <FileText size={17} />
                          </span>
                          <div>
                            <strong>{d.name}</strong>
                            <small>Business knowledge</small>
                          </div>
                        </button>
                      </td>
                      <td>{d.source}</td>
                      <td>
                        <Status status={d.status} />
                      </td>
                      <td className="os-mono">{d.size}</td>
                      <td>
                        <time>{d.updated}</time>
                      </td>
                      <td>
                        <button
                          className="os-quiet-icon"
                          aria-label={"View " + d.name}
                          onClick={() => setSelected(d)}
                        >
                          <ArrowUpRight size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="No matching documents" />
          )
        ) : tab === "Business instructions" ? (
          <div className="os-panel-body">
            <label className="os-field-label">
              Business context & guidelines
              <textarea
                className="os-textarea os-instruction-editor"
                rows={12}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
              />
            </label>
            <div className="os-form-bottom">
              <span>Local sample instructions</span>
              <Button
                variant="default"
                onClick={() =>
                  ui.notify("Business instructions saved to this preview.")
                }
              >
                <Check size={13} />
                Save instructions
              </Button>
            </div>
          </div>
        ) : (
          <div className="os-source-list">
            {[
              {
                app: "notion",
                label: "Notion workspace",
                detail: "Acme Studio · 2 documents",
              },
              {
                app: "sheets",
                label: "Google Drive",
                detail: "Shared business resources · 1 document",
              },
              {
                app: "github",
                label: "Uploaded files",
                detail: "Your workspace documents · 2 documents",
              },
            ].map((s) => (
              <div key={s.label}>
                <AppIcon app={s.app} />
                <div>
                  <strong>{s.label}</strong>
                  <p>{s.detail}</p>
                </div>
                <Status status="Connected" />
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    ui.notify("Source configuration is a visual preview.")
                  }
                >
                  Manage
                  <ArrowUpRight size={12} />
                </Button>
              </div>
            ))}
          </div>
        )}
      </Panel>
      <div className="os-page-callout">
        <BookOpen size={15} />
        <p>
          Better context, better work. Your employees use shared knowledge to
          stay aligned with your business.
        </p>
      </div>
      <Dialog open={upload} onOpenChange={setUpload}>
        <DialogContent>
          <DialogTitle>Add to your knowledge</DialogTitle>
          <DialogDescription>
            Select a sample file to preview how uploaded documents appear. File
            contents are not uploaded or processed.
          </DialogDescription>
          <input
            ref={fileInput}
            type="file"
            className="sr-only"
            accept=".pdf,.txt,.md,.docx"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              ui.setDocs((old) => [
                {
                  id: crypto.randomUUID(),
                  name: file.name,
                  type: "Document",
                  size: Math.max(1, Math.round(file.size / 1024)) + " KB",
                  updated: "Just now",
                  source: "Uploaded",
                  status: "Ready",
                },
                ...old,
              ]);
              setUpload(false);
              ui.notify(
                "File name added to the local preview. Nothing was uploaded.",
              );
            }}
          />
          <button
            className="os-upload-zone"
            onClick={() => fileInput.current?.click()}
          >
            <CloudUpload size={29} />
            <strong>Choose a document</strong>
            <span>PDF, TXT, Markdown, or DOCX</span>
            <small>Preview only · Stays on your device</small>
          </button>
          <div className="os-dialog-actions">
            <Button onClick={() => setUpload(false)}>Cancel</Button>
            <Button
              variant="default"
              onClick={() => fileInput.current?.click()}
            >
              <Upload size={13} />
              Choose file
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <DialogContent>
          <DialogTitle>{selected?.name}</DialogTitle>
          <DialogDescription>
            Sample knowledge document · {selected?.source}
          </DialogDescription>
          <div className="os-document-preview">
            <span className="os-eyebrow">DOCUMENT PREVIEW</span>
            <h3>Clarity, context, and a consistent experience.</h3>
            <p>
              This is a sample document in the Auvantra interface preview. In a
              connected workspace, your team’s approved business resources would
              appear here.
            </p>
            <h4>Guidelines</h4>
            <ul>
              <li>Keep communication helpful and concise.</li>
              <li>Use verified business information.</li>
              <li>Request approval before consequential actions.</li>
            </ul>
          </div>
          <div className="os-dialog-actions">
            <Button onClick={() => setSelected(null)}>Close preview</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
export function ActivityPage() {
  const ui = useUI();
  const [search, setSearch] = useState(""),
    [filter, setFilter] = useState("All events"),
    [selected, setSelected] = useState<(typeof activity)[number] | null>(null);
  const events = activity.filter(
    (e) =>
      (filter === "All events" || e.type === filter) &&
      (
        e.action +
        " " +
        e.detail +
        " " +
        ui.agents.find((a) => a.id === e.agentId)?.name
      )
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  return (
    <>
      <PageHeading
        title="Activity"
        description="A clear, continuous view of what your workforce is doing."
        actions={
          <span className="os-activity-live">
            <span className="os-live-dot" />
            Live-style sample feed
          </span>
        }
      />
      <div className="os-page-toolbar">
        <div className="os-toolbar-left">
          <SearchField
            value={search}
            onChange={setSearch}
            placeholder="Search activity…"
          />
          <FilterSelect
            value={filter}
            onChange={setFilter}
            label="Event type"
            options={[
              "All events",
              "Running",
              "Completed",
              "In review",
              "Failed",
            ]}
          />
        </div>
        <span className="os-caption">October 27, 2026</span>
      </div>
      <Panel>
        <div className="os-activity-date">
          <CalendarLabel />
          TODAY<span>{events.length} events</span>
        </div>
        {events.length ? (
          <div className="os-activity-timeline">
            {events.map((e) => {
              const a = ui.agents.find((a) => a.id === e.agentId);
              return (
                <button
                  key={e.id}
                  className="os-activity-event"
                  onClick={() => setSelected(e)}
                >
                  <span
                    className={
                      "os-event-symbol os-event-" +
                      e.type.toLowerCase().replace(" ", "-")
                    }
                  >
                    {e.type === "Completed" ? (
                      <CheckCircle2 size={16} />
                    ) : e.type === "In review" ? (
                      <ShieldCheck size={16} />
                    ) : e.type === "Failed" ? (
                      <X size={16} />
                    ) : (
                      <Activity size={16} />
                    )}
                  </span>
                  <div className="os-activity-event-body">
                    <div>
                      {a && <AgentAvatar agent={a} size="xs" />}
                      <strong>{a?.name}</strong>
                      <span>{e.action}</span>
                    </div>
                    <p>{e.detail}</p>
                    <span className="os-activity-app">
                      <AppIcon app={e.app} small />
                      {e.app[0].toUpperCase() + e.app.slice(1)}
                      <i />
                      <span>Sample event</span>
                    </span>
                  </div>
                  <time>{e.time}</time>
                  <ChevronRight size={13} />
                </button>
              );
            })}
          </div>
        ) : (
          <Empty title="No events match your filters" />
        )}
        <div className="os-activity-end">
          <span />
          You’re up to date
          <span />
        </div>
      </Panel>
      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <DialogContent>
          <DialogTitle>Event details</DialogTitle>
          <DialogDescription>{selected?.detail}</DialogDescription>
          {selected && (
            <>
              <div className="os-event-detail">
                <Status status={selected.type} />
                <p>
                  {ui.agents.find((a) => a.id === selected.agentId)?.name}{" "}
                  {selected.action}.
                </p>
                <dl className="os-property-list">
                  <div>
                    <dt>Event ID</dt>
                    <dd className="os-mono">{selected.id}</dd>
                  </div>
                  <div>
                    <dt>Time</dt>
                    <dd>{selected.time}</dd>
                  </div>
                  <div>
                    <dt>Environment</dt>
                    <dd>UI demonstration</dd>
                  </div>
                </dl>
              </div>
              <div className="os-dialog-actions">
                <Button onClick={() => setSelected(null)}>Close</Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
function CalendarLabel() {
  return <Clock3 size={12} />;
}
