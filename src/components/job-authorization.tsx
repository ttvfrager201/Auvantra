"use client";
import {
  ArrowUpRight,
  Check,
  LockKeyhole,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
export type JobCapability = {
  accountId: string;
  toolkit: string;
  name: string;
  tools: { slug: string; name: string; description: string }[];
};
export function permissionLabel(name: string, slug: string) {
  const label =
    name && name !== slug ? name : slug.split("_").slice(1).join(" ");
  return label
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/^\w/, (c) => c.toUpperCase());
}
export function explicitEmails(objective: string) {
  return [
    ...new Set(
      objective.match(
        /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?/g,
      ) || [],
    ),
  ].join(", ");
}
export function JobAuthorization({
  employee,
  capabilities,
  loading,
  selected,
  onSelected,
  destinations,
  onDestinations,
}: {
  employee: string;
  capabilities: JobCapability[];
  loading: boolean;
  selected: string[];
  onSelected: (values: string[]) => void;
  destinations: string;
  onDestinations: (value: string) => void;
}) {
  const count = capabilities
    .flatMap((c) => c.tools)
    .filter((t) => selected.includes(t.slug)).length;
  return (
    <section className="job-permissions" aria-label="Autopilot permissions">
      <div className="job-permissions-heading">
        <span className="job-permissions-symbol">
          <ShieldCheck size={21} />
        </span>
        <div>
          <span className="job-permissions-eyebrow">
            YOU SET THE BOUNDARIES
          </span>
          <h2>Autopilot, with guardrails</h2>
          <p>{employee} handles the routine work. You stay in control.</p>
        </div>
        <span className="job-permissions-badge">
          <LockKeyhole size={12} />
          Scoped access
        </span>
      </div>
      {loading ? (
        <div className="job-permissions-loading">
          <Sparkles size={17} />
          <div>
            <strong>Finding the right permissions</strong>
            <p>Checking the connected apps needed for your job…</p>
          </div>
        </div>
      ) : capabilities.length ? (
        <>
          <div className="job-permissions-apps">
            {capabilities.map((app) => (
              <div className="job-permission-app" key={app.accountId}>
                <div className="job-permission-app-heading">
                  <span className="job-permission-avatar">
                    {app.name.charAt(0).toUpperCase()}
                  </span>
                  <div>
                    <strong>
                      {app.name.charAt(0).toUpperCase() + app.name.slice(1)}
                    </strong>
                    <span>
                      <i />
                      Connected account
                    </span>
                  </div>
                </div>
                <div className="job-permission-actions">
                  {app.tools.map((tool) => (
                    <button
                      type="button"
                      key={tool.slug}
                      className={`job-permission-option ${selected.includes(tool.slug) ? "enabled" : ""}`}
                      aria-pressed={selected.includes(tool.slug)}
                      onClick={() =>
                        onSelected(
                          selected.includes(tool.slug)
                            ? selected.filter((s) => s !== tool.slug)
                            : [...selected, tool.slug],
                        )
                      }
                    >
                      <span className="job-permission-tick">
                        {selected.includes(tool.slug) && <Check size={12} />}
                      </span>
                      {permissionLabel(tool.name, tool.slug)}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <div className="job-permission-destinations">
            <label htmlFor="job-destinations">
              Allowed destinations{" "}
              <span>Only these recipients or projects</span>
            </label>
            <input
              id="job-destinations"
              value={destinations}
              onChange={(event) => onDestinations(event.target.value)}
              placeholder="Add an email address or exact project destination"
            />
            <p>
              Separated by commas. Suggestions from your request are shown here
              for you to review.
            </p>
          </div>
          <div className="job-permission-boundary">
            <span>
              <Check size={15} />
              {count} routine {count === 1 ? "action" : "actions"} selected
            </span>
            <span>
              <ShieldCheck size={15} />
              High-risk actions still need approval
            </span>
          </div>
          <details className="job-permission-details">
            <summary>
              View exact permissions <ArrowUpRight size={12} />
            </summary>
            {capabilities.map((app) => (
              <div key={app.accountId}>
                <strong>
                  {app.name} · {app.accountId}
                </strong>
                <ul>
                  {app.tools
                    .filter((t) => selected.includes(t.slug))
                    .map((t) => (
                      <li key={t.slug}>{t.slug}</li>
                    ))}
                </ul>
              </div>
            ))}
          </details>
        </>
      ) : (
        <div className="job-permissions-empty">
          <ShieldCheck size={22} />
          <p>These actions need your review.</p>
          <span>
            No routine actions are available for automatic execution. Switch to
            Review to let {employee} prepare them for approval.
          </span>
        </div>
      )}
      {capabilities.length > 0 && !loading && (
        <p className="job-permission-consent">
          By choosing <strong>Authorize &amp; Start</strong>, you allow only the
          selected actions and destinations for this job. Everything else comes
          back to you.
        </p>
      )}
    </section>
  );
}
