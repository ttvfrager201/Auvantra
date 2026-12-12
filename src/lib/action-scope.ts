import { employeeRequest } from "./employee-intent";
import {
  deterministicIntent,
  enforcePolicy,
  actionPolicy,
  policyResult,
} from "./intent-policy";
export function enforceActionScope(
  objective: string,
  instruction: string,
  action: {
    tool: string;
    toolkit: string;
    write: boolean;
    args: Record<string, unknown>;
  },
) {
  const fixed = deterministicIntent(instruction);
  if (fixed) enforcePolicy(fixed);
  enforcePolicy(actionPolicy(action.tool, action.args, action.write));
  const administrative = employeeRequest(objective);
  if (administrative?.operation === "external_employee_records") {
    if (action.toolkit !== "monday")
      enforcePolicy(
        policyResult(
          "NEEDS_CLARIFICATION",
          "ACTION_OUTSIDE_REQUEST",
          "This request is for Monday.com records. Review any change of destination before proceeding.",
        ),
      );
    // The provider schema and live account permissions are checked separately.
    // Reads can discover the requested board; they do not create users or send messages.
    if (!action.write) return true;
    const itemName = action.args.item_name ?? action.args.name;
    const columns = action.args.column_values;
    const emptyColumns =
      columns == null ||
      columns === "" ||
      columns === "{}" ||
      (typeof columns === "object" &&
        !Array.isArray(columns) &&
        Object.keys(columns).length === 0);
    if (
      !/^MONDAY_CREATE_(?:ITEM|SUBITEM)$/.test(action.tool) ||
      typeof itemName !== "string" ||
      !administrative.names.includes(itemName) ||
      !emptyColumns
    ) {
      enforcePolicy(
        policyResult(
          "NEEDS_CLARIFICATION",
          "ACTION_OUTSIDE_REQUEST",
          "The prepared action must create one of the requested Monday.com employee records. Invitations, messages and additional changes need a separate request.",
        ),
      );
    }
    return true;
  }
  return false;
}
