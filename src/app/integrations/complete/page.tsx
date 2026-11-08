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
    <main className="auth-form-wrap" style={{ minHeight: "100dvh" }}>
      <div>
        <h1>Return to your chat</h1>
        <p>
          You can close this window. Your chat will check the connection status
          automatically.
        </p>
        <a href="/dashboard">Open Auvantra</a>
      </div>
    </main>
  );
}
