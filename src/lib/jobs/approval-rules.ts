import { requiresSensitiveConfirmation } from "../tool-risk";
export type ApprovalRule = {
  toolkit: string;
  resourceGroups: string[][];
  nameField?: string;
  label: string;
  deniedArguments?: string[];
};
/** Explicit routine-operation policy. Discovery/schema validation still comes from the provider. */
export const jobApprovalRules: Record<string, ApprovalRule> = {
  MONDAY_CREATE_ITEM: {
    toolkit: "monday",
    resourceGroups: [["board_id"]],
    nameField: "item_name",
    label: "board items",
  },
  GITHUB_CREATE_ISSUE: {
    toolkit: "github",
    resourceGroups: [["owner", "repo"], ["repository_id"]],
    nameField: "title",
    label: "issues",
  },
  ASANA_CREATE_TASK: {
    toolkit: "asana",
    resourceGroups: [["project_id"], ["projects"], ["project"]],
    nameField: "name",
    label: "tasks",
  },
  TODOIST_CREATE_TASK: {
    toolkit: "todoist",
    resourceGroups: [["project_id"]],
    nameField: "content",
    label: "tasks",
  },
  TRELLO_CREATE_CARD: {
    toolkit: "trello",
    resourceGroups: [["idList"], ["id_list"], ["list_id"]],
    nameField: "name",
    label: "cards",
    deniedArguments: ["idMembers", "members"],
  },
  TRELLO_ADD_CARDS: {
    toolkit: "trello",
    resourceGroups: [["idList"], ["id_list"], ["list_id"]],
    nameField: "name",
    label: "cards",
    deniedArguments: ["idMembers", "members"],
  },
  GOOGLECALENDAR_CREATE_EVENT: {
    toolkit: "googlecalendar",
    resourceGroups: [["calendar_id"]],
    nameField: "summary",
    label: "private calendar events",
    deniedArguments: [
      "attendees",
      "guests",
      "recurrence",
      "send_notifications",
      "send_updates",
    ],
  },
  NOTION_CREATE_PAGE: {
    toolkit: "notion",
    resourceGroups: [
      ["parent_id"],
      ["parent_page_id"],
      ["parent_database_id"],
      ["parent"],
    ],
    label: "pages",
    deniedArguments: ["permissions", "sharing"],
  },
  HUBSPOT_CREATE_CONTACT: {
    toolkit: "hubspot",
    resourceGroups: [[]],
    label: "contact records",
  },
  GOOGLESHEETS_UPDATE_VALUES: {
    toolkit: "googlesheets",
    resourceGroups: [["spreadsheet_id", "range"]],
    label: "cell-value updates",
  },
};
function present(value: unknown) {
  return (
    value !== undefined &&
    value !== null &&
    value !== "" &&
    JSON.stringify(value) !== "{}" &&
    (!Array.isArray(value) || value.length > 0)
  );
}
export function jobApprovalRule(action: {
  tool: string;
  toolkit: string;
  args: Record<string, unknown>;
}) {
  const rule = jobApprovalRules[action.tool];
  if (
    !rule ||
    rule.toolkit !== action.toolkit ||
    requiresSensitiveConfirmation(action.tool)
  )
    return;
  for (const key of rule.deniedArguments || []) {
    const value = action.args[key];
    if (present(value) && value !== false && JSON.stringify(value) !== "{}")
      return;
  }
  const keys = rule.resourceGroups.find((group) =>
    group.every((key) => present(action.args[key])),
  );
  if (!keys) return;
  return {
    rule,
    resource: Object.fromEntries(keys.map((key) => [key, action.args[key]])),
  };
}
/** Names are explicit user data; arbitrary future content cannot be auto-approved. */
export function namedOperationList(objective: string): string[] | undefined {
  const parts = objective
    .trim()
    .replace(/\s+/g, " ")
    .split(/\s*(?:[.,]\s*)?(?:name them exactly:|named|titled)\s*/i);
  if (parts.length !== 2) return;
  const count = /\b(?:create|add|make|log|schedule)\s+(\d+)\b/i.exec(parts[0]);
  if (!count) return;
  const n = Number(count[1]);
  if (n < 1 || n > 100) return;
  const list = parts[1].replace(/[.\s]+$/, "");
  const range =
    /^([\p{L}_-]+)(\d+)\s+(?:through|to)\s+([\p{L}_-]+)(\d+)$/u.exec(list);
  let names: string[];
  if (range) {
    if (range[1] !== range[3] || Number(range[4]) - Number(range[2]) + 1 !== n)
      return;
    names = Array.from(
      { length: n },
      (_, i) => `${range[1]}${Number(range[2]) + i}`,
    );
  } else
    names = list
      .replace(/,\s*and\s+/gi, ",")
      .split(/\s*,\s*|\s+and\s+/)
      .filter(Boolean);
  if (
    names.length !== n ||
    new Set(names).size !== n ||
    names.some((name) => name.length > 200 || /[\r\n\x00-\x1f]/.test(name))
  )
    return;
  return names;
}
export function operationLabel(action: {
  tool: string;
  toolkit: string;
  args: Record<string, unknown>;
}) {
  const match = jobApprovalRule(action);
  return match?.rule.nameField
    ? String(action.args[match.rule.nameField] ?? action.tool)
    : match?.rule.label || action.tool;
}
