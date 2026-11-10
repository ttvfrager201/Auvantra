import Link from "next/link";
import { MarketingPage } from "@/components/marketing-shell";
import { marketingMetadata } from "@/lib/seo";
export const metadata = marketingMetadata(
  "/about",
  "About Auvuntra | A workspace for people and AI",
  "Learn why Auvuntra brings AI employees, everyday tasks, and human oversight together, with Alex helping coordinate work in one shared workspace.",
);
export default function About() {
  return (
    <MarketingPage
      title="Good work still needs a human point of view."
      intro="Auvuntra is a workspace for working with AI employees. It brings the task, the tools, and the decision about what happens next into the same place."
    >
      <section>
        <h2>More room for the work that matters</h2>
        <div>
          <p>
            Everyday work stretches across conversations, calendars, and
            connected applications. Asking AI for a draft is one step. Knowing
            which task it belongs to, what it needs access to, and whether it
            should take action is the rest of the job.
          </p>
          <p>
            Auvuntra brings those pieces together. Alex helps you coordinate
            work, specialist AI employees take on defined roles, and workflows
            give recurring tasks a structure you can inspect.
          </p>
        </div>
      </section>
      <section>
        <h2>A team you can direct</h2>
        <div>
          <p>
            The starting point is a clear responsibility: preparing a reply,
            helping with a booking, or organizing the next step in a customer
            conversation. You choose the employee’s purpose and connect the
            applications needed for the task.
          </p>
          <p>
            As work develops, you can review proposed actions and follow
            activity in your workspace. Learn how the pieces fit together on our{" "}
            <Link href="/features">features page</Link>.
          </p>
        </div>
      </section>
      <section>
        <h2>Oversight is part of the work</h2>
        <div>
          <p>
            Useful automation needs boundaries. Application permissions, plan
            limits, and approvals shape what can happen. A subscription upgrade
            adds capacity; it does not override application permissions or
            safety checks.
          </p>
          <p>
            Start with a small task, review the result, and build from there.
            Our <Link href="/pricing">plans</Link> explain the capacity
            available at each stage, and our{" "}
            <Link href="/billing-policy">usage policy</Link> explains how work
            is measured.
          </p>
        </div>
      </section>
    </MarketingPage>
  );
}
