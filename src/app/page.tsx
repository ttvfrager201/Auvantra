import Link from "next/link";
import {
  Users,
  Check,
  CalendarDays,
  Mail,
  ShieldCheck,
  Workflow,
  MessageSquare,
  Paperclip,
} from "lucide-react";
import { MarketingHeader, MarketingFooter } from "@/components/marketing-shell";
import { marketingMetadata, siteUrl, supportEmail } from "@/lib/seo";
import styles from "./landing.module.css";
export const metadata = marketingMetadata(
  "/",
  "AgentOS | Your AI team, ready to work",
  "Meet Alex and your AI team. Connect your apps, delegate everyday work, and review the actions that matter in one workspace.",
);
const questions = [
  [
    "What can I ask Alex to do?",
    "Start with the work already on your plate: research a question, prepare a reply, plan a meeting, or coordinate a task across your connected apps.",
  ],
  [
    "Do I stay in control?",
    "Yes. Review proposed actions in your workspace and approve the work that needs your permission before it runs.",
  ],
  [
    "Can I use my existing apps?",
    "Connect the supported apps you already work in. Your team uses those connections to carry out tasks in your workspace.",
  ],
  [
    "How do I get started?",
    "Create a free account, set up your workspace, and give Alex your first task. You can explore paid plans as your needs grow.",
  ],
];
export default function Home() {
  return (
    <div className={styles.page}>
      {siteUrl && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "Organization",
              name: "AgentOS",
              url: siteUrl,
              email: supportEmail,
              logo: `${siteUrl}/android-chrome-512x512.png`,
            }).replace(/</g, "\\u003c"),
          }}
        />
      )}
      <MarketingHeader />
      <main id="main-content">
        <section className={styles.hero}>
          <div className={styles.copy}>
            <div className={styles.alex} aria-hidden="true">
              <span className={styles.monogram}>a.</span>
            </div>
            <h1>
              Your next chapter.
              <br />A team to help write it.
            </h1>
            <p>
              Meet Alex, the AI teammate who brings your apps,
              <br className={styles.desktopBreak} /> your people, and your next
              steps together.
            </p>
            <div className={styles.actions}>
              <Link href="/signup" className={styles.primary}>
                Meet your AI team
              </Link>
              <Link href="/features" className={styles.secondary}>
                See what’s possible
              </Link>
            </div>
            <span className={styles.heroNote}>
              Start free. No credit card required.
            </span>
          </div>
          <div className={styles.demoStage}>
            <aside
              className={styles.preview}
              aria-label="Illustrative AgentOS workspace"
            >
              <div className={styles.previewSidebar}>
                <strong>AgentOS</strong>
                <span className={styles.previewSelected}>
                  <MessageSquare size={16} /> Ask Alex
                </span>
                <span>
                  <Users size={16} /> Your team
                </span>
                <span>
                  <Workflow size={16} /> Workflows
                </span>
                <span>
                  <ShieldCheck size={16} /> Approvals
                </span>
                <small>Example workspace</small>
              </div>
              <div className={styles.previewMain}>
                <div className={styles.previewTop}>
                  <span>Alex / Your working day</span>
                  <span>Illustration</span>
                </div>
                <div className={styles.demoConversation}>
                  <div className={styles.message}>
                    Help me get ready for the week.
                  </div>
                  <div className={styles.alexReply}>
                    <span className={styles.smallMonogram}>a.</span>
                    <div>
                      <strong>Let’s take a few things off your list.</strong>
                      <p>
                        I can prepare the follow-ups and find a meeting time.
                        You review the details before anything goes out.
                      </p>
                    </div>
                  </div>
                  <div className={styles.task}>
                    <Mail size={20} />
                    <div>
                      <strong>Customer follow-up</strong>
                      <span>A draft reply, ready for your review</span>
                    </div>
                    <span className={styles.done}>
                      <Check size={14} /> Draft ready
                    </span>
                  </div>
                  <div className={styles.task}>
                    <CalendarDays size={20} />
                    <div>
                      <strong>Team check-in</strong>
                      <span>A proposed time for your next meeting</span>
                    </div>
                    <span className={styles.wait}>Review needed</span>
                  </div>
                  <Link href="/signup" className={styles.demoComposer}>
                    <span>What would you like to work on?</span>
                    <Paperclip size={18} />
                  </Link>
                </div>
              </div>
            </aside>
          </div>
        </section>
        <section className={styles.appStrip}>
          <p>A new teammate. The tools you already know.</p>
          <div>
            <span>Gmail</span>
            <span>Slack</span>
            <span>Google Calendar</span>
            <span>Notion</span>
            <span>HubSpot</span>
          </div>
          <Link href="/integrations">Explore connected apps</Link>
        </section>
        <section className={styles.benefitSection}>
          <div className={styles.sectionHeading}>
            <h2>
              From “I need to”
              <br />
              to “ready for you.”
            </h2>
            <p>
              Give your team the brief.
              <br />
              Keep your attention on the bigger picture.
            </p>
          </div>
          <div className={styles.benefits}>
            <article>
              <div className={styles.featureArt}>
                <MessageSquare size={36} />
                <span>“Prepare a follow-up for this inquiry.”</span>
                <span className={styles.replyChip}>Alex is on it.</span>
              </div>
              <h3>Start with a conversation.</h3>
              <p>
                Explain the outcome in your own words. Alex helps turn the
                request into a clear next step.
              </p>
            </article>
            <article>
              <div className={styles.featureArt}>
                <span className={styles.monogram}>a.</span>
                <div className={styles.team}>
                  <span>Sales</span>
                  <span>Support</span>
                  <span>Scheduling</span>
                </div>
                <span>A team with a brief, not just a title.</span>
              </div>
              <h3>Make room for your AI team.</h3>
              <p>
                Give specialists a purpose, instructions, and the connected
                tools they need.
              </p>
            </article>
            <article>
              <div className={styles.featureArt}>
                <ShieldCheck size={36} />
                <span>Customer follow-up</span>
                <span className={styles.reviewChip}>
                  <Check size={16} /> Ready for your review
                </span>
              </div>
              <h3>You have the final say.</h3>
              <p>
                See what’s proposed, review the details, and approve the actions
                that need your permission.
              </p>
            </article>
          </div>
        </section>
        <section className={styles.workflowSection}>
          <div>
            <Workflow size={34} />
            <h2>
              Good work deserves
              <br />a repeat performance.
            </h2>
            <p>
              Turn the tasks you do again and again into workflows. Keep the
              steps, connected apps, and activity together, so you can follow
              the work from start to finish.
            </p>
            <Link className={styles.secondary} href="/features">
              Explore workflows
            </Link>
          </div>
          <div className={styles.workflowDemo}>
            <span>New customer inquiry</span>
            <i />
            <span>Prepare a reply with Alex</span>
            <i />
            <span>
              <ShieldCheck size={18} /> Review and approve
            </span>
            <small>An example of a repeatable workflow</small>
          </div>
        </section>
        <section className={styles.faq}>
          <h2>
            A few things you might
            <br />
            be wondering.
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
          <span className={styles.monogram}>a.</span>
          <h2>
            Your next chapter.
            <br />
            With a little more help.
          </h2>
          <p>Bring the work. Alex will help with the next step.</p>
          <Link href="/signup" className={styles.primary}>
            Get started free
          </Link>
        </section>
      </main>
      <MarketingFooter />
    </div>
  );
}
