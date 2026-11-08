import { bulkCampaignBlockedMessage } from "@/lib/mail-capability-policy";
export function MailPolicyNotice({ id }: { id: string }) {
  return (
    <section
      className="campaign-readiness"
      aria-label="Campaign sending policy"
      data-campaign-id={id}
    >
      <h3>Campaign sending is blocked for now</h3>
      <p>{bulkCampaignBlockedMessage}</p>
      <p>
        Your prepared messages remain available for review and copying. Sender
        setup and preview confirmation cannot enable bulk sending.
      </p>
    </section>
  );
}
