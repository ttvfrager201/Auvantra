import Link from "next/link";
import { MarketingPage } from "@/components/marketing-shell";
import { marketingMetadata } from "@/lib/seo";
export const metadata = marketingMetadata(
  "/features",
  "AI employees, approvals & workflows | AUVANTRA features",
  "Explore Alex, specialist AI employees, connected applications, human approvals, and repeatable workflows in the AUVANTRA workspace.",
);
export default function Features() {
  return (
    <MarketingPage
      variant="product"
      title="From a conversation to work you can follow."
      intro="Coordinate an AI team without losing sight of the task. AUVANTRA brings conversations, specialist roles, workflows, and approvals into one workspace."
    >
      <section>
        <h2>Alex, your supervisor AI</h2>
        <div>
          <p>
            Start with the outcome you need. Discuss a task with Alex, provide
            context, and work through the next step in a conversation. Use the
            workspace to keep your team’s work organized rather than scattering
            instructions across unrelated chats.
          </p>
        </div>
      </section>
      <section>
        <h2>Specialists with a purpose</h2>
        <div>
          <p>
            Give AI employees defined responsibilities and the tools relevant to
            their work. A sales assistant can focus on an inquiry while a
            booking assistant helps with scheduling. Clear roles make it easier
            to decide what to delegate and what to review yourself.
          </p>
        </div>
      </section>
      <section>
        <h2>Repeatable workflows</h2>
        <div>
          <p>
            Turn recurring tasks into saved workflows. Scheduling and connected
            app events can start work where your plan and application support
            them. Review workflow activity to understand what ran and where your
            attention is needed.
          </p>
          <p>
            Workflow runs and AI processing have separate allowances.{" "}
            <Link href="/billing-policy">
              See how workflow usage is counted
            </Link>
            .
          </p>
        </div>
      </section>
      <section>
        <h2>Approvals and visible usage</h2>
        <div>
          <p>
            Review actions that require approval before allowing them to
            continue. Keep an eye on message, workflow, and work-credit
            allowances from Billing &amp; usage. Every plan includes manual
            approvals.
          </p>
          <p>
            Your connected accounts determine which tools are available. Explore{" "}
            <Link href="/integrations">how integrations work</Link> before
            connecting an application.
          </p>
        </div>
      </section>
    </MarketingPage>
  );
}
