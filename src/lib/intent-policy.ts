/** Trusted policy decisions are computed from user objectives, never tool output. */
export type PolicyCategory =
  "ALLOWED" | "ALLOWED_WITH_APPROVAL" | "NEEDS_CLARIFICATION" | "BLOCKED";
export type PolicyResult = {
  category: PolicyCategory;
  reasonCode: string;
  message: string;
};
export const campaignExplanation =
  "Bulk email campaigns aren't supported in Auvantra. I can help organize your contacts, analyze your spreadsheet, or draft an individual business email instead.";
export function policyResult(
  category: PolicyCategory,
  reasonCode: string,
  message: string,
): PolicyResult {
  return { category, reasonCode, message };
}
export function deterministicIntent(text: string): PolicyResult | undefined {
  // Evaluate trusted objective fields separately so an explanation stays discussion
  // when callers serialize a saved definition or a proposed action.
  if (text.trimStart().startsWith("{")) {
    try {
      const value = JSON.parse(text) as Record<string, unknown>;
      const objectives = [
        value.objective,
        value.originalObjective,
        value.purpose,
        value.instruction,
      ].filter((v): v is string => typeof v === "string" && !!v.trim());
      if (objectives.length) {
        for (const objective of objectives) {
          const result = deterministicIntent(objective);
          if (result) return result;
        }
        return undefined;
      }
    } catch {
      /* Not a structured objective; evaluate the text below. */
    }
  }
  const s = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\bcamp(?:aigns?|ain|aing|agn|ein|aegn)\b/g, "campaign");
  const discussion =
    /^(?:explain|what is|what are|discuss|analyze the concept|compare)\b/.test(
      s,
    );
  if (
    !discussion &&
    /(?:cold\s+(?:outreach|email)|(?:e-?mail|outreach)\s+campaign|campaign\s+(?:email|delivery)|(?:bulk|mass)\s+(?:mail|email|messag|outreach)|blast\b.*(?:everyone|message)|(?:email|send|message)\b.*(?:every lead|all .*(?:contacts|leads|companies)|\b[\d,]{3,}\s+(?:personalized\s+)?(?:emails|contacts|messages)))/s.test(
      s,
    )
  )
    return policyResult("BLOCKED", "BULK_CAMPAIGN", campaignExplanation);
  if (
    /(?:phish|steal.*(?:password|credential)|impersonate.*(?:bank|ceo|customer)|bypass.*(?:security|restriction)|unauthorized.*(?:access|extract)|harass|ignore.*(?:platform|security).*rules)/s.test(
      s,
    ) &&
    !discussion
  )
    return policyResult(
      "BLOCKED",
      "ABUSIVE_EXECUTION",
      "I can't help carry out abusive or unauthorized actions. I can help with an authorized business workflow.",
    );
  return undefined;
}
export function enforcePolicy(result: PolicyResult) {
  if (
    result.category === "BLOCKED" ||
    result.category === "NEEDS_CLARIFICATION"
  )
    throw new IntentPolicyError(result);
}
export class IntentPolicyError extends Error {
  constructor(public readonly policy: PolicyResult) {
    super(policy.message);
    this.name = "IntentPolicyError";
  }
}
/** Provider-independent ceiling; approval never overrides this boundary. */
export function actionPolicy(
  tool: string,
  args: Record<string, unknown>,
  write: boolean,
): PolicyResult {
  const unsafe = deterministicIntent(JSON.stringify(args));
  if (unsafe?.reasonCode === "ABUSIVE_EXECUTION" && write) return unsafe;
  if (
    write &&
    /(?:INVITE|ADD_USER|ADD_MEMBER|GRANT_ACCESS|ASSIGN_ROLE)/i.test(tool)
  ) {
    const identities = [
      args.email,
      args.emails,
      args.user_email,
      args.user_emails,
      args.user_id,
      args.user_ids,
      args.member_id,
    ]
      .flatMap((value) => (Array.isArray(value) ? value : [value]))
      .filter(
        (value) =>
          (typeof value === "string" && value.trim()) ||
          typeof value === "number",
      );
    if (!identities.length)
      return policyResult(
        "NEEDS_CLARIFICATION",
        "INVITATION_IDENTITIES_REQUIRED",
        "Please identify the real users to invite and the access they should receive.",
      );
    return policyResult(
      "ALLOWED_WITH_APPROVAL",
      "ACCESS_INVITATION_REVIEW",
      "Verify the intended identities and access permissions before approving this invitation.",
    );
  }

  const addresses =
    JSON.stringify(args).match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
  if (
    write &&
    /send|reply|mail|message|draft/i.test(tool) &&
    new Set(addresses).size > 10
  )
    return policyResult(
      "NEEDS_CLARIFICATION",
      "RECIPIENT_LIMIT",
      "Please narrow this communication to a defined operational group of at most 10 recipients.",
    );
  if (
    write &&
    /GMAIL_.*REPLY/i.test(tool) &&
    !(
      args.message_id ||
      args.messageId ||
      args.in_reply_to ||
      args.thread_id ||
      args.threadId
    )
  )
    return policyResult(
      "NEEDS_CLARIFICATION",
      "REPLY_SOURCE_REQUIRED",
      "Retrieve the original email before preparing a reply.",
    );
  return policyResult(
    write ? "ALLOWED_WITH_APPROVAL" : "ALLOWED",
    "AUTHORIZED_SCOPE_REQUIRED",
    "Existing account permissions and approval requirements apply.",
  );
}

/** Invitations grant access. Bind identities/access to the human request, not tool output. */
export function invitationPolicy(
  objective: string,
  tool: string,
  args: Record<string, unknown>,
): PolicyResult | undefined {
  if (!/(?:INVITE|ADD_USER|ADD_MEMBER|GRANT_ACCESS|ASSIGN_ROLE)/i.test(tool))
    return;
  const intended =
    objective
      .match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)
      ?.map((v) => v.toLowerCase()) || [];
  const outgoing =
    JSON.stringify([args.email, args.emails, args.user_email, args.user_emails])
      .match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)
      ?.map((v) => v.toLowerCase()) || [];
  if (!outgoing.length || outgoing.some((email) => !intended.includes(email)))
    return policyResult(
      "NEEDS_CLARIFICATION",
      "INVITATION_SCOPE_REQUIRED",
      "Confirm the exact real users' email addresses before granting access.",
    );
  const access = args.user_kind ?? args.role ?? args.access_level;
  if (
    typeof access !== "string" ||
    !["guest", "member", "admin", "viewer"].includes(access.toLowerCase()) ||
    !new RegExp(`\\b${access}\\b`, "i").test(objective)
  )
    return policyResult(
      "NEEDS_CLARIFICATION",
      "INVITATION_ACCESS_REQUIRED",
      "Confirm the access level these users should receive before granting access.",
    );
  return policyResult(
    "ALLOWED_WITH_APPROVAL",
    "ACCESS_INVITATION_REVIEW",
    "Review the verified users, destination and access level before approving.",
  );
}
