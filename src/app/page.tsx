import Image from "next/image";
import Link from "next/link";
import { Check, Mail, ShieldCheck, CalendarDays } from "lucide-react";
import { MarketingHeader, MarketingFooter } from "@/components/marketing-shell";
import { WorkStory } from "@/components/work-story";
import { PLAN_LIMITS } from "@/lib/billing";
import { marketingMetadata, siteUrl, supportEmail } from "@/lib/seo";
import styles from "./landing.module.css";
export const metadata = marketingMetadata(
  "/",
  "AUVANTRA | More life. Less busywork.",
  "Delegate everyday work to your AI team. Connect your tools, follow progress, and review the decisions that need you.",
);
const questions = [
  [
    "What can I delegate?",
    "Start with a focused task: research a question, prepare a customer reply, or help organize a meeting. Available actions depend on the apps you connect and the permissions you grant.",
  ],
  [
    "Who is Alex?",
    "Alex is your supervisor AI. Talk through a task, provide context, and coordinate work with specialist AI employees in your workspace.",
  ],
  [
    "Do I stay in control?",
    "Every plan includes manual approvals. Actions that require permission pause for review, and your workspace keeps the work and its activity together.",
  ],
  [
    "Can I try it for free?",
    "Yes. Free includes Alex and one specialist, one connected app, and monthly usage allowances. No payment card is required. Compare the plans for the full limits.",
  ],
];
export default function Home() {
  return (
    <div className={styles.page}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "Organization",
            name: "AUVANTRA",
            url: siteUrl,
            email: supportEmail,
          }).replace(/</g, "\\u003c"),
        }}
      />
      <MarketingHeader />
      <main id="main-content">
        <section className={styles.hero}>
          <div className={styles.copy}>
            <p className={styles.introLine}>
              Your business, with a little more breathing room.
            </p>
            <h1>
              <span>More life.</span>
              <span>Less busywork.</span>
            </h1>
            <p>
              Meet the AI team that helps move everyday work forward. Give Alex
              the brief, connect your tools, and keep the decisions that matter.
            </p>
            <div className={styles.actions}>
              <Link href="/signup" className={styles.primary}>
                Create your free workspace
              </Link>
              <a href="#a-working-day" className={styles.secondary}>
                See a working day
              </a>
            </div>
            <span className={styles.heroNote}>
              Start free. No credit card required.
            </span>
          </div>
          <div className={styles.portraitStage}>
            <div className={styles.portraitBackdrop} aria-hidden="true" />
            <Image
              src="/images/auvantra-owner.webp"
              alt="A business owner smiling as she checks her phone"
              fill
              sizes="(max-width: 700px) 100vw, 50vw"
              preload
              className={styles.portrait}
            />
            <div
              className={`${styles.notification} ${styles.firstNotification}`}
            >
              <span className={styles.noticeIcon}>
                <Mail size={19} />
              </span>
              <div>
                <strong>One less thing on your list.</strong>
                <span>Customer reply ready to review</span>
              </div>
              <Check size={16} />
            </div>
            <div
              className={`${styles.notification} ${styles.secondNotification}`}
            >
              <span className={styles.noticeIcon}>
                <CalendarDays size={19} />
              </span>
              <div>
                <strong>A little more organized.</strong>
                <span>Meeting time proposed</span>
              </div>
            </div>
            <span className={styles.exampleNote}>
              Illustrative tasks. You decide what happens next.
            </span>
          </div>
        </section>
        <div className={styles.promiseStrip}>
          <span>A clear brief.</span>
          <span>A capable AI team.</span>
          <span>You, in control.</span>
        </div>
        <section className={styles.problem}>
          <p>
            There’s the business you love.
            <br />
            And the work around it.
          </p>
          <div>
            <h2>Make space for the first.</h2>
            <p>
              The follow-ups. The planning. The same task, again. AUVANTRA
              brings your AI team and connected tools into one workspace, so the
              next step is easier to see—and easier to delegate.
            </p>
          </div>
        </section>
        <WorkStory />
        <section className={styles.capabilities}>
          <div className={styles.sectionHeading}>
            <h2>
              A team with purpose.
              <br />A place for the whole picture.
            </h2>
            <Link href="/features" className={styles.secondary}>
              Explore the product
            </Link>
          </div>
          <div className={styles.featureSplit}>
            <div className={styles.teamBoard}>
              <span className={styles.boardLabel}>Your AI team</span>
              <div className={styles.supervisor}>
                <span>A</span>
                <div>
                  <strong>Alex</strong>
                  <p>Coordinates the next step</p>
                </div>
              </div>
              <div className={styles.specialists}>
                <div>
                  <span>R</span>
                  <strong>Research</strong>
                  <p>A clearer starting point</p>
                </div>
                <div>
                  <span>O</span>
                  <strong>Operations</strong>
                  <p>Everyday work, organized</p>
                </div>
              </div>
              <small>Example roles. Create a team around your work.</small>
            </div>
            <div className={styles.featureCopy}>
              <h3>
                Give each teammate
                <br />a clear responsibility.
              </h3>
              <p>
                Define an employee’s role, instructions, and tools. Keep the
                context close to the work, with Alex helping coordinate the next
                move.
              </p>
              <Link href="/features">Meet your AI workforce</Link>
            </div>
          </div>
          <div className={styles.workflowSection}>
            <div className={styles.featureCopy}>
              <h3>
                Do the good work.
                <br />
                Then make it repeatable.
              </h3>
              <p>
                Save recurring tasks as workflows. Follow the steps, review
                activity, and see where a decision is needed. Scheduling and app
                triggers are available where your plan and connection support
                them.
              </p>
              <Link href="/features">Discover workflows</Link>
            </div>
            <div className={styles.workflowDemo}>
              <span>Prepare a customer follow-up</span>
              <i />
              <span>Use the connected tools</span>
              <i />
              <span>
                <ShieldCheck size={18} /> Pause for required approvals
              </span>
              <small>Example workflow</small>
            </div>
          </div>
        </section>
        <section className={styles.control}>
          <div>
            <ShieldCheck size={28} />
            <h2>
              Useful help.
              <br />
              Clear boundaries.
            </h2>
          </div>
          <div>
            <article>
              <h3>Your connections, your choice.</h3>
              <p>
                Authorize the accounts you want to use. Available actions follow
                the permissions granted to those accounts.
              </p>
            </article>
            <article>
              <h3>Room for a human decision.</h3>
              <p>
                Review actions that require your approval. Follow job progress
                and activity without guessing what happened.
              </p>
            </article>
            <Link href="/integrations" className={styles.lightLink}>
              Understand connected apps
            </Link>
          </div>
        </section>
        <section className={styles.gettingStarted}>
          <h2>
            A small start.
            <br />A different kind of day.
          </h2>
          <ol>
            <li>
              <strong>Create your workspace</strong>
              <p>A home for your business and AI team.</p>
            </li>
            <li>
              <strong>Connect what you need</strong>
              <p>Choose an available app and review its permissions.</p>
            </li>
            <li>
              <strong>Give Alex your first task</strong>
              <p>Start focused. Review the result. Build from there.</p>
            </li>
          </ol>
        </section>
        <section className={styles.homePricing}>
          <div>
            <h2>
              Start small.
              <br />
              Grow at your pace.
            </h2>
            <p>Monthly plans. Visible allowances. Manual approvals included.</p>
            <Link href="/pricing" className={styles.secondary}>
              Compare plans and limits
            </Link>
          </div>
          <div className={styles.priceSummary}>
            {(["free", "starter", "pro", "business"] as const).map((id) => (
              <Link href="/pricing" key={id}>
                <strong>{id[0].toUpperCase() + id.slice(1)}</strong>
                <span>
                  ${PLAN_LIMITS[id].priceCents / 100}
                  <small>/month</small>
                </span>
              </Link>
            ))}
          </div>
        </section>
        <section className={styles.faq}>
          <h2>
            A few things
            <br />
            worth knowing.
          </h2>
          <div>
            {questions.map(([q, a]) => (
              <details key={q}>
                <summary>{q}</summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </section>
        <section className={styles.closing}>
          <p>There’s more to your day than the to-do list.</p>
          <h2>
            Make room for
            <br />
            what comes next.
          </h2>
          <Link href="/signup" className={styles.primary}>
            Get started free
          </Link>
          <span>AUVANTRA</span>
        </section>
      </main>
      <MarketingFooter />
    </div>
  );
}
