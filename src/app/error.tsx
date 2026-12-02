"use client";
import Link from "next/link";
import { BrandLogo } from "@/components/brand-logo";
export default function PageError({ reset }: { reset: () => void }) {
  return (
    <main className="agentos ao-route-state">
      <BrandLogo size={48} />
      <h1>This page could not load.</h1>
      <p>
        The connection or service may be temporarily unavailable. Try loading
        the page again, or contact the team if it continues.
      </p>
      <div>
        <button className="button primary" onClick={reset}>
          Try again
        </button>
        <Link href="/contact" className="button">
          Get help
        </Link>
      </div>
    </main>
  );
}
