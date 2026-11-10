import Link from "next/link";
import {
  ArrowRight,
  Bot,
  Check,
  CircleCheck,
  Clock3,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { MarketingHeader, MarketingFooter } from "@/components/marketing-shell";
import { marketingMetadata, siteUrl, supportEmail } from "@/lib/seo";
export const metadata = marketingMetadata(
  "/",
  "Auvuntra | AI employees, workflows & human oversight",
  "Bring AI employees, connected apps, and repeatable workflows into one workspace. Meet Alex, review actions, and build your AI team with Auvuntra.",
);
import styles from "./landing.module.css";

export default function Home() {
  return (
    <div className={styles.page}>
      {siteUrl && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@graph": [
                {
                  "@type": "Organization",
                  "@id": `${siteUrl}/#organization`,
                  name: "Auvuntra",
                  email: supportEmail,
                  url: siteUrl,
                  logo: `${siteUrl}/android-chrome-512x512.png`,
                },
                {
                  "@type": "WebSite",
                  "@id": `${siteUrl}/#website`,
                  name: "Auvuntra",
                  url: siteUrl,
                  publisher: { "@id": `${siteUrl}/#organization` },
                },
              ],
            }).replace(/</g, "\\u003c"),
          }}
        />
      )}
      <MarketingHeader />
      <main id="main-content">
        <section className={styles.hero}>
          <div className={styles.copy}>
            <span className={styles.eyebrow}>
              <Sparkles size={15} /> YOUR AI TEAM, WORKING WITH YOU
            </span>
            <h1>
              Give good work
              <br />a little more room.
            </h1>
            <p>
              Auvuntra brings your AI employees, everyday tasks, and human
              approvals together in one clear workspace.
            </p>
            <div className={styles.actions}>
              <Link href="/signup" className={styles.primary}>
                Build your team <ArrowRight size={17} />
              </Link>
              <Link href="/login" className={styles.secondary}>
                Sign in
              </Link>
            </div>
            <div className={styles.trust}>
              <span>
                <ShieldCheck size={16} /> You stay in control
              </span>
              <span>
                <CircleCheck size={16} /> Review actions before they run
              </span>
            </div>
          </div>
          <aside
            className={styles.preview}
            aria-label="Auvuntra workspace preview"
          >
            <div className={styles.previewTop}>
              <div className={styles.alex}>
                <Sparkles size={27} />
              </div>
              <div>
                <strong>Alex</strong>
                <span>Your supervisor AI</span>
              </div>
              <i>● Online</i>
            </div>
            <div className={styles.team}>
              <span>
                <Bot size={16} /> Sales assistant
              </span>
              <span>
                <Bot size={16} /> Booking assistant
              </span>
              <span>
                <Bot size={16} /> Support assistant
              </span>
            </div>
            <div className={styles.taskTitle}>
              A little work, moving forward
            </div>
            <div className={styles.task}>
              <span className={styles.app}>✉</span>
              <span>Prepare a reply to a new inquiry</span>
              <span className={styles.done}>
                <Check size={14} /> Ready to review
              </span>
            </div>
            <div className={styles.task}>
              <span className={styles.app}>▦</span>
              <span>Find a time for the team meeting</span>
              <span className={styles.wait}>
                <Clock3 size={14} /> Needs approval
              </span>
            </div>
            <div className={styles.previewFoot}>People and AI, in sync.</div>
          </aside>
        </section>
        <section className={styles.benefits}>
          <article>
            <span>
              <Bot size={19} />
            </span>
            <h2>A team with clear roles</h2>
            <p>
              Give each AI employee a purpose and the right tools for the work.
            </p>
          </article>
          <article>
            <span>
              <ShieldCheck size={19} />
            </span>
            <h2>Human oversight built in</h2>
            <p>
              Review meaningful actions and stay in charge of what happens next.
            </p>
          </article>
          <article>
            <span>
              <Sparkles size={19} />
            </span>
            <h2>Work that keeps moving</h2>
            <p>
              Turn repeatable tasks into workflows your team can review and
              improve.
            </p>
          </article>
        </section>
      </main>
      <MarketingFooter />
    </div>
  );
}
