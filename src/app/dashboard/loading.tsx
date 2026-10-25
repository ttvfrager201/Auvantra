export default function Loading() {
  return (
    <div
      className="week-two w-loading"
      role="status"
      aria-label="Loading workspace"
    >
      <div className="w-loading-frame" aria-hidden="true">
        <span className="w-skeleton" style={{ width: 100 }} />
        <span className="w-skeleton w-skeleton-title" />
        <span className="w-skeleton w-skeleton-subtitle" />
        <div className="w-chat-grid">
          {[0, 1].map((item) => (
            <div className="panel" key={item}>
              <span className="w-skeleton" style={{ width: 140, height: 15 }} />
              <div className="w-response-skeleton">
                <span />
                <span />
                <span />
                <span />
              </div>
            </div>
          ))}
        </div>
      </div>
      <span className="sr-only">Loading your workspace…</span>
    </div>
  );
}
