import Link from "next/link";
import { BrandLogo } from "@/components/brand-logo";
export default function NotFound() {
  return (
    <main className="agentos ao-route-state">
      <BrandLogo size={48} />
      <h1>This page has moved out of view.</h1>
      <p>
        The address may be incomplete or the page may no longer be available.
        Head back to AUVANTRA to find your next step.
      </p>
      <div>
        <Link href="/" className="button primary">
          Back to home
        </Link>
        <Link href="/dashboard" className="button">
          Open workspace
        </Link>
      </div>
    </main>
  );
}
