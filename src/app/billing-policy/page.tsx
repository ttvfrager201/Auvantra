import { MarketingPage } from "@/components/marketing-shell";
import { marketingMetadata } from "@/lib/seo";
export const metadata = marketingMetadata(
  "/billing-policy",
  "Usage & work credits | AUVANTRA",
  "Understand AUVANTRA work credits, message and workflow allowances, monthly resets, reservations, and how connected app actions count toward your plan.",
);
import { workCreditPolicy } from "@/lib/work-credit-policy";
export const dynamic = "force-dynamic";
export default function BillingPolicy() {
  const policy = workCreditPolicy();
  return (
    <MarketingPage
      variant="policy"
      title="Usage & work credits"
      intro="Understand how your team's work is measured, what each allowance covers, and when your budget resets."
    >
      <section>
        <h2>How usage works</h2>
        <div>
          <p>
            Work credits are the monthly usage budget included in your plan.
            Alex and your AI employees use this budget when they process
            information or attempt actions in connected apps. A credit is not a
            message: one task can use several credits, depending on its length
            and the actions it needs.
          </p>
          <p>
            One accepted user message with a usable Alex response consumes one
            Alex message. Assistant chunks, internal calls and model retries do
            not consume additional Alex messages. A saved workflow consumes one
            workflow run per logical execution, including scheduled and
            app-event runs. Approval resumes and recovery do not start another
            run.
          </p>
          <p>
            Gemini execution uses one work credit per{" "}
            {policy.definition.tokensPerCredit.toLocaleString()} observed
            tokens, rounded up per model request. Input, output and thought
            tokens are included. Each dispatched integration tool attempt uses{" "}
            {policy.definition.toolCredits} work credits. These are resource
            units, with no fixed dollar exchange rate. Provider prices can
            differ by model. Ordinary conversation does not consume a
            saved-workflow run.
          </p>
          <p>
            For example, one AI request using{" "}
            {(policy.definition.tokensPerCredit * 2.5).toLocaleString()} tokens
            at the standard rate uses 3 credits. Two app-action attempts add{" "}
            {2 * policy.definition.toolCredits} more, for a total of{" "}
            {3 + 2 * policy.definition.toolCredits} credits. A task can involve
            several AI requests, each rounded up separately. Tokens are small
            pieces of text used by the AI, including your input, its response,
            and internal reasoning. Model multipliers, when listed below, adjust
            the token charge.
          </p>
          <p>
            Your message, workflow-run, and work-credit allowances are separate
            limits. A task must fit within all applicable allowances. If you run
            out, wait for your next billing cycle or change plans to continue.
          </p>
          <p>
            Execution reserves credits before work begins and settles measured
            usage afterward. Unused reservations are released when usage is
            known. A request that exceeds its estimate records actual
            consumption and can leave no credits for further work. An
            interrupted request with an unknown provider outcome retains its
            reservation for reconciliation. We never buy extra credits
            automatically.
          </p>
          <p>
            Free allowances reset on the first day of each calendar month (UTC).
            Paid allowances reset at the subscription billing period. Failed
            chat requests with no usable response do not consume a message;
            resources already consumed by an attempted external action can still
            consume work credits. Retries that dispatch another provider request
            consume the underlying resources.
          </p>
          <p>
            Free includes 10 Alex messages, 25 workflow runs, and 250 work
            credits per month, with Alex plus one specialist, one member, one
            connected app, one active workflow, daily scheduling, and seven days
            of activity history. Free has no expiration date and requires no
            payment card. Paid plans add capacity and app event triggers.
            Subscription level never overrides safety or application
            permissions. Creating an account does not start a paid subscription
            or charge your card.
          </p>
          {Object.keys(policy.definition.modelMultipliers).length > 0 && (
            <section>
              <h2>Model resource multipliers</h2>
              <ul>
                {Object.entries(policy.definition.modelMultipliers).map(
                  ([model, multiplier]) => (
                    <li key={model}>
                      {model}: {multiplier}× token units
                    </li>
                  ),
                )}
              </ul>
            </section>
          )}
          <p>Current policy: {policy.id}</p>
          <a href="/dashboard/billing">Back to Billing &amp; usage</a>
        </div>
      </section>
    </MarketingPage>
  );
}
