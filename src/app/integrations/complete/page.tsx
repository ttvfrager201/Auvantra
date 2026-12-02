"use client";
import { useEffect } from "react";

export default function IntegrationComplete() {
  useEffect(() => {
    // This only prompts a status refresh. The opener verifies the connection
    // through authenticated server polling, never from callback query parameters.
    if (window.opener) {
      window.opener.postMessage(
        { type: "agentos:connection-returned" },
        window.location.origin,
      );
      window.close();
    }
  }, []);
  return (
    <main className="agentos ao-route-state" style={{ minHeight: "100dvh" }}>
      <div>
        <h1>Your connection is being checked.</h1>
        <p>
          You can close this window. Your chat will check the connection status
          automatically.
        </p>
        <a className="button primary" href="/dashboard">
          Open AUVANTRA
        </a>
      </div>
    </main>
  );
}
