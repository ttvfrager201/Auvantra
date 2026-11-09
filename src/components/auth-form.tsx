"use client";
import { BrandLogo } from "@/components/brand-logo";
import { useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Bot,
  Check,
  CircleCheck,
  Clock3,
  Eye,
  EyeOff,
  LockKeyhole,
  Mail,
  Sparkles,
} from "lucide-react";
import styles from "./auth-form.module.css";
export function AuthForm({
  signup = false,
  initialError = "",
  billing = false,
}: {
  signup?: boolean;
  initialError?: string;
  billing?: boolean;
}) {
  const [magicLink, setMagicLink] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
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
        "/api/auth/" + (magicLink ? "magic-link" : signup ? "signup" : "login"),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        },
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (magicLink || result.confirmationRequired) {
        setConfirmation(true);
        setBusy(false);
        return;
      }
      window.location.href = billing ? "/dashboard/billing" : "/dashboard";
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please try again.");
      setBusy(false);
    }
  }
  return (
    <main className={styles.page}>
      <div className={styles.layout}>
        <section className={styles.formSection} aria-labelledby="auth-title">
          <Link href="/" className={styles.brand} aria-label="Auvantra home">
            <BrandLogo size={44} /> Auvantra
          </Link>
          <header className={styles.heading}>
            <h1 id="auth-title">
              {magicLink ? (
                "Forgot your password?"
              ) : (
                <>
                  Welcome to Auvantra <span aria-hidden="true">👋</span>
                </>
              )}
            </h1>
            <p>
              {magicLink
                ? "We’ll email you a magic link to sign in without a password."
                : "Your AI employees are ready to work."}
            </p>
          </header>
          <nav className={styles.tabs} aria-label="Account access">
            <Link href="/login" aria-current={!signup ? "page" : undefined}>
              Sign in
            </Link>
            <Link href="/signup" aria-current={signup ? "page" : undefined}>
              Create account
            </Link>
          </nav>
          {confirmation ? (
            <div className={styles.notice} role="status">
              <CircleCheck size={24} />
              <p>
                {magicLink
                  ? "If an account exists for this email, you’ll receive a magic link. Open it in this browser to sign in. Check your spam folder too."
                  : "Check your inbox for a confirmation email. Open the link to finish setting up your workspace, then sign in."}
              </p>
            </div>
          ) : (
            <form onSubmit={submit} className={styles.form}>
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
                      placeholder="Your business name"
                      minLength={2}
                      maxLength={100}
                      required
                      autoComplete="organization"
                    />
                  </label>
                </>
              )}
              <label>
                Email
                <span className={styles.inputWrap}>
                  <Mail size={20} aria-hidden="true" />
                  <input
                    name="email"
                    type="email"
                    placeholder="Enter your email"
                    required
                    autoComplete="email"
                  />
                </span>
              </label>
              {!magicLink && (
                <label>
                  Password
                  <span className={styles.inputWrap}>
                    <LockKeyhole size={20} aria-hidden="true" />
                    <input
                      name="password"
                      type={showPassword ? "text" : "password"}
                      placeholder={
                        signup
                          ? "At least 12 characters"
                          : "Enter your password"
                      }
                      minLength={signup ? 12 : 1}
                      maxLength={128}
                      required
                      autoComplete={
                        signup ? "new-password" : "current-password"
                      }
                    />
                    <button
                      type="button"
                      className={styles.reveal}
                      aria-label={
                        showPassword ? "Hide password" : "Show password"
                      }
                      aria-pressed={showPassword}
                      onClick={() => setShowPassword(!showPassword)}
                    >
                      {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
                    </button>
                  </span>
                </label>
              )}
              {!signup && !magicLink && (
                <button
                  type="button"
                  className={styles.forgot}
                  disabled={busy}
                  onClick={() => {
                    setMagicLink(true);
                    setError("");
                  }}
                >
                  Forgot password?
                </button>
              )}
              {error && (
                <p role="alert" className={styles.error}>
                  {error}
                </p>
              )}
              <button className={styles.submit} disabled={busy}>
                {busy
                  ? "One moment…"
                  : magicLink
                    ? "Send magic link"
                    : signup
                      ? "Create workspace"
                      : "Continue"}
                {!busy && <ArrowRight size={20} aria-hidden="true" />}
              </button>
            </form>
          )}
          {magicLink && (
            <button
              type="button"
              className={styles.forgot}
              disabled={busy}
              onClick={() => {
                setMagicLink(false);
                setConfirmation(false);
                setError("");
              }}
            >
              Back to sign in
            </button>
          )}
          <div className={styles.divider}>
            <span>Or continue with</span>
          </div>
          <a href="/auth/google" className={styles.google}>
            <svg width="21" height="21" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M21.6 12.23c0-.71-.06-1.39-.18-2.05H12v3.88h5.38a4.6 4.6 0 0 1-2 3.02v2.52h3.24c1.89-1.74 2.98-4.3 2.98-7.37Z"
              />
              <path
                fill="#34A853"
                d="M12 22c2.7 0 4.96-.9 6.62-2.4l-3.24-2.52c-.9.6-2.05.96-3.38.96-2.6 0-4.8-1.76-5.59-4.12H3.07v2.6A10 10 0 0 0 12 22Z"
              />
              <path
                fill="#FBBC05"
                d="M6.41 13.92A6 6 0 0 1 6.1 12c0-.67.11-1.32.31-1.92v-2.6H3.07A10 10 0 0 0 2 12c0 1.61.38 3.14 1.07 4.52l3.34-2.6Z"
              />
              <path
                fill="#EA4335"
                d="M12 5.96c1.47 0 2.79.5 3.82 1.5l2.86-2.86A9.6 9.6 0 0 0 12 2a10 10 0 0 0-8.93 5.48l3.34 2.6A6 6 0 0 1 12 5.96Z"
              />
            </svg>
            Continue with Google
          </a>
          <p className={styles.switch}>
            {signup ? "Already have a workspace?" : "New to Auvantra?"}{" "}
            <Link href={signup ? "/login" : "/signup"}>
              {signup ? "Sign in" : "Create account"}
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </p>
          <p className={styles.security}>
            <LockKeyhole size={14} aria-hidden="true" /> A secure workspace for
            you and your AI team.
          </p>
        </section>
        <aside className={styles.preview} aria-label="Meet your AI team">
          <div className={styles.previewHeader}>
            <div className={styles.alex}>
              <Sparkles size={42} fill="currentColor" strokeWidth={1} />
            </div>
            <div>
              <h2>Meet Alex</h2>
              <p>Your supervisor AI</p>
            </div>
          </div>
          <div className={styles.team}>
            {["Finance AI", "Research AI", "Ops AI"].map((name) => (
              <span key={name}>
                <span className={styles.bot}>
                  <Bot size={21} />
                </span>
                <i />
                {name}
              </span>
            ))}
            <span className={styles.more}>+8 more</span>
          </div>
          <div className={styles.activity}>
            <p className={styles.exampleLabel}>A glimpse of your workspace</p>
            {[
              {
                app: "M",
                appClass: styles.gmail,
                task: "Check emails and draft replies",
                owner: "Alex",
                done: true,
              },
              {
                app: "#",
                appClass: styles.slack,
                task: "Review expense requests",
                owner: "Finance AI",
                done: false,
              },
              {
                app: "31",
                appClass: styles.calendar,
                task: "Schedule team offsite",
                owner: "Ops AI",
                done: true,
              },
            ].map((row) => (
              <div className={styles.activityRow} key={row.task}>
                <span
                  className={`${styles.appIcon} ${row.appClass}`}
                  aria-hidden="true"
                >
                  {row.app}
                </span>
                <span className={styles.task}>{row.task}</span>
                <span className={styles.owner}>
                  <Bot size={18} />
                  {row.owner}
                </span>
                <span className={row.done ? styles.complete : styles.waiting}>
                  {row.done ? <Check size={14} /> : <Clock3 size={14} />}
                  {row.done ? "Completed" : "Needs approval"}
                </span>
              </div>
            ))}
          </div>
          <div className={styles.caption}>
            <h2>Delegate work to AI employees</h2>
            <p>
              Have Alex coordinate your AI team, automate everyday work, and
              keep your projects moving forward.
            </p>
          </div>
          <div className={styles.previewFooter}>
            <Sparkles size={15} /> Your workforce, in sync.
          </div>
        </aside>
      </div>
    </main>
  );
}
