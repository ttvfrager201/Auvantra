import { BrandLogo } from "@/components/brand-logo";
export default function Loading() {
  return (
    <div
      className="agentos au-loading"
      role="status"
      aria-label="Loading workspace"
    >
      <header aria-hidden="true">
        <BrandLogo size={38} />
        {[1, 2, 3, 4, 5].map((i) => (
          <span key={i} />
        ))}
      </header>
      <main aria-hidden="true">
        <div className="ao-loading-title" />
        <div className="ao-loading-note" />
        <div className="ao-loading-composer" />
        <div className="ao-loading-lines">
          {[1, 2, 3, 4].map((i) => (
            <span key={i} />
          ))}
        </div>
      </main>
      <span className="sr-only">Loading your workspace…</span>
    </div>
  );
}
