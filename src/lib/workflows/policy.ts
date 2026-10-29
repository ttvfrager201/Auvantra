import type { Action, Definition, Step } from "./schema";
// Unknown write types remain manual. Only narrowly named routine operations qualify.
export function routineAction(tool: string) {
  return /^(GMAIL_(SEND_EMAIL|REPLY_TO_THREAD)|(?:MONDAY|GITHUB|TODOIST|ASANA|TRELLO)_(CREATE_TASK|CREATE_ISSUE|CREATE_ITEM))$/.test(
    tool,
  );
}
export function automaticAction(
  definition: Definition,
  step: Step,
  action: Action,
) {
  if (definition.approvalMode !== "automatic" || !routineAction(action.tool))
    return false;
  const scope = definition.authorization?.scopes.find(
    (s) =>
      s.employeeId === step.employeeId &&
      s.toolkit === action.toolkit &&
      s.accountId === action.accountId &&
      s.tools.includes(action.tool),
  );
  if (!scope) return false;
  if (action.tool.startsWith("GMAIL_")) {
    if (
      [action.args.to, action.args.recipient_email, action.args.recipient].some(
        (v) => v !== undefined && typeof v !== "string",
      )
    )
      return false;
    const recipients = [
      action.args.to,
      action.args.recipient_email,
      action.args.recipient,
      action.args.cc,
      action.args.bcc,
      action.args.extra_recipients,
    ]
      .flatMap((v) => (Array.isArray(v) ? v : [v]))
      .filter((v) => v !== undefined && v !== "");
    if (!recipients.length || !scope.recipients.length) return false;
    return recipients.every(
      (v) =>
        typeof v === "string" &&
        v
          .split(/[,;]/)
          .every((r) =>
            scope.recipients.some(
              (allowed) => allowed.toLowerCase() === r.trim().toLowerCase(),
            ),
          ),
    );
  }
  // Destination fields are bound by exact scope recipients for project/task writes too.
  const destinations = [
    action.args.project_id,
    action.args.board_id,
    action.args.repo !== undefined
      ? action.args.owner
        ? `${action.args.owner}/${action.args.repo}`
        : action.args.repo
      : undefined,
    action.args.repository,
  ].filter((v) => v !== undefined);
  return (
    destinations.length > 0 &&
    destinations.every((v) => scope.recipients.includes(String(v)))
  );
}
