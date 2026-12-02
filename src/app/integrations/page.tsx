import Link from "next/link";
import { MarketingPage } from "@/components/marketing-shell";
import { marketingMetadata } from "@/lib/seo";
export const metadata = marketingMetadata(
  "/integrations",
  "Connected apps & integrations | AUVANTRA",
  "Learn how to connect applications to AUVANTRA, authorize access, assign tools to AI employees, and review actions across your connected accounts.",
);
export default function Integrations() {
  return (
    <MarketingPage
      variant="product"
      title="Your tools. A shared place to work."
      intro="Connect the applications your team uses, then give your AI employees access to the tools they need for a specific job."
    >
      <section>
        <h2>Start with the task</h2>
        <div>
          <p>
            Decide what you want to accomplish before connecting an account.
            Preparing an email reply needs different access from finding a
            meeting time. In your workspace, browse the available applications
            and choose the connection that fits the work.
          </p>
          <p>
            Application availability and supported actions depend on the
            integration provider and your account’s authorization. The workspace
            shows the connections and tools available to you.
          </p>
        </div>
      </section>
      <section>
        <h2>Authorize the right account</h2>
        <div>
          <p>
            Complete the application’s connection flow with the account you
            intend to use. The permissions you authorize determine which
            operations an AI employee can access. If a connection expires or an
            operation needs additional access, reconnect the application and
            review its permissions.
          </p>
        </div>
      </section>
      <section>
        <h2>Put connections to work</h2>
        <div>
          <p>
            Assign relevant tools to an employee or use them in a workflow.
            Begin with a focused task and review the result before expanding the
            workflow. Actions that need approval can pause for your review.
          </p>
          <p>
            Free includes one connected application. Paid plans add connection
            capacity and multi-app workflows.{" "}
            <Link href="/pricing">Compare connected app allowances</Link>.
          </p>
        </div>
      </section>
      <section>
        <h2>Keep a boundary around access</h2>
        <div>
          <p>
            An integration does not give an AI employee unrestricted access to
            an application. Your account authorization, available tools, and
            workspace controls still apply. Subscription limits and
            application-provider limits can also affect whether an action can
            run.
          </p>
          <p>
            Learn more about{" "}
            <Link href="/features">employee roles and approvals</Link> before
            building a broader workflow.
          </p>
        </div>
      </section>
    </MarketingPage>
  );
}
