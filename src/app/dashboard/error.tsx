"use client";
import Link from "next/link";
import { AlertCircle, RotateCcw } from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
export default function ErrorView({ reset }: { reset: () => void }) {
  return (
    <main className="agentos ao-route-state">
      <BrandLogo size={48} />
      <AlertCircle size={26} />
      <h1>Let’s get you back to work.</h1>
      <p>
        Your workspace couldn’t load. Try again; your saved work is still in
        your account.
      </p>
      <div>
        <button className="button primary" onClick={reset}>
          <RotateCcw size={16} /> Try again
        </button>
        <Link className="button" href="/dashboard">
          Back to workspace
        </Link>
      </div>
    </main>
  );
}
