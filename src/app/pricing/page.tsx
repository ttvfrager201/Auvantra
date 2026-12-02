import Link from "next/link";
import { MarketingHeader, MarketingFooter } from "@/components/marketing-shell";
import { marketingMetadata, siteUrl } from "@/lib/seo";
export const metadata = marketingMetadata(
  "/pricing",
  "Pricing & plans | AUVANTRA",
  "Compare AUVANTRA Free, Starter, Pro, and Business plans. See monthly AI messages, workflow runs, work credits, and connected app limits.",
);
import { PLAN_LIMITS } from "@/lib/billing";
import styles from "../landing.module.css";
export default function Pricing() {
  return (
    <div className={styles.page}>
      <MarketingHeader />
      <main id="main-content">
        <section className={styles.pricingSection}>
          <div className={styles.pricingHeading}>
            <h1>Choose how your team works.</h1>
            <p>
              Start free with Alex and one connected app. Upgrade as your team
              grows.
            </p>
            <p>
              No card required for Free. Paid plans are billed monthly and can
              be managed or canceled from your workspace.
            </p>
          </div>
          <div className={styles.pricingGrid}>
            {(["free", "starter", "pro", "business"] as const).map((id) => {
              const p = PLAN_LIMITS[id];
              return (
                <article
                  className={styles.pricingCard}
                  key={id}
                  data-popular={id === "pro"}
                >
                  <header>
                    <h2>{id[0].toUpperCase() + id.slice(1)}</h2>
                    {id === "pro" && <span>More capacity</span>}
                  </header>
                  <p className={styles.pricingPrice}>
                    ${p.priceCents / 100}
                    <small>/month</small>
                  </p>
                  <Link
                    href={id === "free" ? "/signup" : "/dashboard/billing"}
                    className={styles.primary}
                  >
                    {id === "free"
                      ? "Start free"
                      : `Choose ${id[0].toUpperCase() + id.slice(1)}`}
                  </Link>
                  <ul>
                    <li>
                      {p.chatMessages.toLocaleString()} Alex messages / month
                    </li>
                    <li>
                      {p.workflowRuns.toLocaleString()} workflow runs / month
                    </li>
                    <li>
                      {p.workCredits.toLocaleString()} work credits / month
                    </li>
                    <li>{p.employees} active AI employees</li>
                    <li>
                      {id === "business"
                        ? "Unlimited connected applications, subject to provider limits and abuse safeguards"
                        : `${p.applications} connected applications`}
                    </li>
                    {id === "free" ? (
                      <>
                        <li>Alex + 1 specialist · 1 member</li>
                        <li>1 active workflow · Daily scheduling</li>
                        <li>7-day activity history</li>
                        <li>No card required</li>
                      </>
                    ) : (
                      <li>Multi-app workflows</li>
                    )}
                    <li>Manual approvals</li>
                  </ul>
                </article>
              );
            })}
          </div>
          <div className={styles.pricingDetails}>
            <h2>Clear limits. Work you can follow.</h2>
            <p>
              Every plan includes manual approvals. Free includes one connected
              app and a monthly allowance that resets on the first of each month
              (UTC). Work credits cover AI processing and actions in connected
              apps; message and workflow limits apply separately. Upgrade in
              your workspace when you need more capacity.
            </p>
            <Link href="/billing-policy">
              How usage and work credits are measured
            </Link>
          </div>
        </section>
      </main>
      <MarketingFooter />
    </div>
  );
}
