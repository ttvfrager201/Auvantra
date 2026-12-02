import Link from "next/link";
import { MarketingPage } from "@/components/marketing-shell";
import { marketingMetadata, supportEmail } from "@/lib/seo";
export const metadata = marketingMetadata(
  "/contact",
  "Contact & account help | AUVANTRA",
  "Find the right next step for AUVANTRA account access, billing, connected applications, and product questions, with links to relevant guides and account tools.",
);
export default function Contact() {
  const email = supportEmail;
  return (
    <MarketingPage
      variant="contact"
      title="Find your next step with AUVANTRA."
      intro="Whether you’re exploring the product or working through an account question, start with the information and account tools below."
    >
      {email && (
        <section>
          <h2>Contact the team</h2>
          <div>
            <p>
              Email <a href={`mailto:${email}`}>{email}</a> with your question
              and the page or feature it concerns. For account questions,
              include the email you use to sign in. Please leave out passwords,
              API keys, payment card details, and private customer information.
            </p>
          </div>
        </section>
      )}
      <section>
        <h2>Choosing a plan</h2>
        <div>
          <p>
            Our <Link href="/pricing">pricing page</Link> lists the monthly
            allowances for each plan. The{" "}
            <Link href="/billing-policy">usage and work-credit guide</Link>{" "}
            explains how messages, workflow runs, and app actions count toward
            those allowances.
          </p>
          <p>
            Already have an account?{" "}
            <Link href="/dashboard/billing">Open Billing &amp; usage</Link> to
            review your plan and manage your subscription after signing in.
          </p>
        </div>
      </section>
      <section>
        <h2>Account access</h2>
        <div>
          <p>
            Use the <Link href="/login">sign-in page</Link> to access your
            workspace. If you have forgotten your password, choose Forgot
            password? there to request a sign-in link. Use the email address
            associated with your account.
          </p>
        </div>
      </section>
      <section>
        <h2>Connections and workflows</h2>
        <div>
          <p>
            If a connected application needs attention, check its connection in
            your workspace and review the permissions associated with that
            account. Our <Link href="/integrations">integrations guide</Link>{" "}
            explains how authorization affects available actions.
          </p>
          <p>
            For a workflow question, review the workflow’s activity and any
            pending approval first. That context helps you identify the step
            that needs attention.
          </p>
        </div>
      </section>
    </MarketingPage>
  );
}
