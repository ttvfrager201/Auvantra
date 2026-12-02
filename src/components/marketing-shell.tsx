import Link from "next/link";
import { Menu } from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import { publicPages, supportEmail } from "@/lib/seo";
import styles from "@/app/landing.module.css";
function Navigation() {
  return (
    <nav aria-label="Main navigation">
      {publicPages.slice(1, 6).map(([href, label]) => (
        <Link key={href} href={href}>
          {label}
        </Link>
      ))}
      <Link href="/login">Sign in</Link>
      <Link href="/signup" className={styles.navCta}>
        Get started
      </Link>
    </nav>
  );
}
export function MarketingHeader() {
  return (
    <header className={styles.header}>
      <a href="#main-content" className={styles.skipLink}>
        Skip to content
      </a>
      <Link href="/" className={styles.brand}>
        <BrandLogo size={34} />
        AUVANTRA
      </Link>
      <Navigation />
      <details className={styles.mobileNav}>
        <summary aria-label="Toggle navigation">
          <Menu size={23} />
        </summary>
        <Navigation />
      </details>
    </header>
  );
}
export function MarketingFooter() {
  return (
    <footer className={styles.footer}>
      <Link href="/">AUVANTRA</Link>
      <nav aria-label="Footer navigation">
        {publicPages.slice(1).map(([href, label]) => (
          <Link key={href} href={href}>
            {label}
          </Link>
        ))}
        <a href={`mailto:${supportEmail}`}>Email the team</a>
      </nav>
      <span>More room for what matters.</span>
    </footer>
  );
}
export function MarketingPage({
  title,
  intro,
  children,
  variant = "editorial",
}: {
  title: string;
  intro: string;
  children: React.ReactNode;
  variant?: "editorial" | "product" | "contact" | "policy";
}) {
  return (
    <div className={styles.page}>
      <MarketingHeader />
      <main id="main-content" className={styles.story} data-variant={variant}>
        <div className={styles.storyHeading}>
          <h1>{title}</h1>
          <p>{intro}</p>
        </div>
        <div className={styles.storyBody}>{children}</div>
        <div className={styles.actions}>
          <Link href="/signup" className={styles.primary}>
            Create your free workspace
          </Link>
          <Link href="/pricing" className={styles.secondary}>
            Explore pricing
          </Link>
        </div>
      </main>
      <MarketingFooter />
    </div>
  );
}
