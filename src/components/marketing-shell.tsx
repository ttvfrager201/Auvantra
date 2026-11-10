import Link from "next/link";
import { BrandLogo } from "@/components/brand-logo";
import { publicPages } from "@/lib/seo";
import styles from "@/app/landing.module.css";
export function MarketingHeader() {
  return (
    <header className={styles.header}>
      <a href="#main-content" className={styles.skipLink}>
        Skip to content
      </a>
      <Link href="/" className={styles.brand}>
        <BrandLogo size={42} />
        Auvuntra
      </Link>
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
    </header>
  );
}
export function MarketingFooter() {
  return (
    <footer className={styles.footer}>
      <Link href="/">Auvuntra</Link>
      <nav aria-label="Footer navigation">
        {publicPages.slice(1).map(([href, label]) => (
          <Link key={href} href={href}>
            {label}
          </Link>
        ))}
      </nav>
      <span>Your workforce, in sync.</span>
    </footer>
  );
}
export function MarketingPage({
  title,
  intro,
  children,
}: {
  title: string;
  intro: string;
  children: React.ReactNode;
}) {
  return (
    <div className={styles.page}>
      <MarketingHeader />
      <main id="main-content" className={styles.story}>
        <div className={styles.storyHeading}>
          <h1>{title}</h1>
          <p>{intro}</p>
        </div>
        <div className={styles.storyBody}>{children}</div>
        <div className={styles.actions}>
          <Link href="/signup" className={styles.primary}>
            Build your AI team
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
