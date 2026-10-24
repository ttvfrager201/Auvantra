"use client";
import { useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  Layers3,
  ShieldCheck,
  Workflow,
  Check,
} from "lucide-react";
export function AuthForm({
  signup = false,
  initialError = "",
}: {
  signup?: boolean;
  initialError?: string;
}) {
  const [error, setError] = useState(initialError);
  const [confirmation, setConfirmation] = useState(false);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const data = Object.fromEntries(new FormData(e.currentTarget));
    try {
      const response = await fetch(
        "/api/auth/" + (signup ? "signup" : "login"),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        },
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (result.confirmationRequired) {
        setConfirmation(true);
        setBusy(false);
        return;
      }
      window.location.href = "/dashboard";
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please try again.");
      setBusy(false);
    }
  }
  return (
    <main className="auth-page">
      <section className="auth-story">
        <Link href="/" className="brand">
          <span className="brand-mark">
            <Layers3 size={23} />
          </span>
          Agent<span>OS</span>
        </Link>
        <div>
          <span className="eyebrow light">
            A LITTLE LESS BUSYWORK. A LOT MORE BUSINESS.
          </span>
          <h1>
            Your next great
            <br />
            hire is already
            <br />
            <em>here.</em>
          </h1>
          <p>
            Build an AI team that takes care of the work.
            <br />
            You stay in control of what happens next.
          </p>
          <div className="story-chips">
            <span>
              <Workflow size={16} /> Bounded workflows
            </span>
            <span>
              <ShieldCheck size={16} /> Human approvals
            </span>
          </div>
        </div>
        <small>YOUR WORKFORCE, IN SYNC.</small>
      </section>
      <section className="auth-form-wrap">
        <div className="auth-form">
          <span className="badge">
            <span className="dot" /> SECURE BUSINESS WORKSPACE
          </span>
          <h2>{signup ? "Make room for better work." : "Welcome back."}</h2>
          <p className="muted">
            {signup
              ? "Create your workspace and meet your first AI employee."
              : "Your team is ready when you are."}
          </p>
          {confirmation ? (
            <div className="form-notice" role="status">
              <Check size={18} />
              <span>
                Check your inbox for a confirmation email. Open the link to
                finish setting up your workspace. If you already have an
                account, sign in below.
              </span>
            </div>
          ) : (
            <form onSubmit={submit}>
              {signup && (
                <>
                  <label>
                    Your name
                    <input
                      name="name"
                      placeholder="Jamie Morgan"
                      minLength={2}
                      maxLength={80}
                      required
                      autoComplete="name"
                    />
                  </label>
                  <label>
                    Business name
                    <input
                      name="business"
                      placeholder="Brightside Cleaning"
                      minLength={2}
                      maxLength={100}
                      required
                      autoComplete="organization"
                    />
                  </label>
                </>
              )}
              <label>
                Email address
                <input
                  name="email"
                  type="email"
                  placeholder="you@company.com"
                  required
                  autoComplete="email"
                />
              </label>
              <label>
                Password
                <input
                  name="password"
                  type="password"
                  placeholder={
                    signup ? "At least 12 characters" : "Your password"
                  }
                  minLength={signup ? 12 : 1}
                  maxLength={128}
                  required
                  autoComplete={signup ? "new-password" : "current-password"}
                />
              </label>
              {error && (
                <p role="alert" className="error">
                  {error}
                </p>
              )}
              <button className="button primary full" disabled={busy}>
                {busy ? "One moment…" : signup ? "Create workspace" : "Sign in"}
                <ArrowUpRight size={17} />
              </button>
            </form>
          )}
          <p className="auth-switch">
            {signup ? "Already have a workspace?" : "New to AgentOS?"}{" "}
            <Link href={signup ? "/login" : "/signup"}>
              {signup ? "Sign in" : "Create an account"}
            </Link>
          </p>
          <div className="auth-note">
            <Check size={16} />
            <span>
              Accounts are secured by Supabase. Email and calendar actions
              remain simulated. Use synthetic customer data.
            </span>
          </div>
        </div>
      </section>
    </main>
  );
}
