import Link from "next/link";
import { BrandLogo } from "@/components/brand-logo";
import { PLAN_LIMITS } from "@/lib/billing";
import styles from "../landing.module.css";
export default function Pricing() {
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <Link href="/" className={styles.brand}>
          <BrandLogo size={42} />
          Auvantra
        </Link>
        <nav aria-label="Main navigation">
          <Link href="/login">Sign in</Link>
          <Link href="/dashboard/billing" className={styles.navCta}>
            Billing &amp; usage
          </Link>
        </nav>
      </header>
      <section className={styles.pricingSection}>
        <div className={styles.pricingHeading}>
          <h1>Choose how your team works.</h1>
          <p>
            Monthly plans for Alex, your AI employees, and connected workflows.
          </p>
          <p>
            Billed monthly. Manage or cancel your subscription from your
            workspace.
          </p>
        </div>
        <div className={styles.pricingGrid}>
          {(["starter", "pro", "business"] as const).map((id) => {
            const p = PLAN_LIMITS[id];
            return (
              <article
                className={styles.pricingCard}
                key={id}
                data-popular={id === "pro"}
              >
                <header>
                  <h2>{id[0].toUpperCase() + id.slice(1)}</h2>
                  {id === "pro" && <span>Most popular</span>}
                </header>
                <p className={styles.pricingPrice}>
                  ${p.priceCents / 100}
                  <small>/month</small>
                </p>
                <Link href="/dashboard/billing" className={styles.primary}>
                  Choose {id[0].toUpperCase() + id.slice(1)}
                </Link>
                <ul>
                  <li>
                    {p.chatMessages.toLocaleString()} Alex messages / month
                  </li>
                  <li>
                    {p.workflowRuns.toLocaleString()} workflow runs / month
                  </li>
                  <li>{p.workCredits.toLocaleString()} work credits / month</li>
                  <li>{p.employees} active AI employees</li>
                  <li>
                    {id === "business"
                      ? "Unlimited connected applications, subject to provider limits and abuse safeguards"
                      : `${p.applications} connected applications`}
                  </li>
                  <li>Multi-app workflows</li>
                  <li>Manual approvals</li>
                </ul>
              </article>
            );
          })}
        </div>
        <div className={styles.pricingDetails}>
          <h2>Clear limits. Work you can follow.</h2>
          <p>
            Every plan includes multi-app workflows and manual approvals. Work
            credits cover AI processing and actions in connected apps; message
            and workflow limits apply separately. Choose a plan in your
            workspace and pay securely through Stripe.
          </p>
          <Link href="/billing-policy">
            How usage and work credits are measured
          </Link>
        </div>
      </section>
    </main>
  );
}
