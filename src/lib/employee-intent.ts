/** A narrow, fully parsed administrative command, not a word/quantity veto. */
export type EmployeeRequest = {
  operation: "internal_employee_creation" | "external_employee_records";
  names: string[];
};
export function employeeRequest(text: string): EmployeeRequest | undefined {
  const normalized = text.trim().replace(/\s+/g, " ");
  const parts = normalized.split(
    /\s*(?:[.,]\s*)?(?:name them exactly:|named)\s*/i,
  );
  if (parts.length !== 2) return;
  const command =
    /^(?:alex[, ]+)?(?:(?:i want you to|please|can you)\s+)?(?:create|add)\s+(\d+)\s+(?:new\s+)?(?:(?:ai\s+)?employees?(?:\s+records)?|board\s+items)(?:\s+as\s+(?:board\s+)?items)?\s+(?:inside|in|on)\s+(agentos|(?:my\s+)?monday\.com)(?:\s+in my work(?:place|space))?(?:\s+please)?(?:\s+(?:on|in)\s+(?:the\s+)?board\s+(?:"[^"\n]{1,120}"|\d+))?[\s.,]*$/i.exec(
      parts[0],
    );
  if (!command) return;
  const count = Number(command[1]);
  if (count < 1 || count > 100) return;
  const list = parts[1].replace(/[.\s]+$/, "");
  const range = /^Employee(\d+)\s+(?:through|to)\s+Employee(\d+)$/i.exec(list);
  const names = range
    ? Array.from(
        {
          length: Math.max(
            0,
            Math.min(101, Number(range[2]) - Number(range[1]) + 1),
          ),
        },
        (_, i) => `Employee${Number(range[1]) + i}`,
      )
    : list
        .replace(/,\s*and\s+/gi, ",")
        .split(/\s*,\s*|\s+and\s+/)
        .filter(Boolean);
  if (
    names.length !== count ||
    new Set(names.map((n) => n.toLowerCase())).size !== count ||
    names.some(
      (name) => name.length > 60 || !/^[\p{L}\p{N} _#’'-]+$/u.test(name),
    )
  )
    return;
  return {
    operation:
      command[2].toLowerCase() === "agentos"
        ? "internal_employee_creation"
        : "external_employee_records",
    names,
  };
}

/** Employee records, platform agents and human accounts are different resources. */
export function mondayEmployeeClarification(
  objective: string,
): string | undefined {
  if (employeeRequest(objective)?.operation !== "external_employee_records")
    return;
  const command = objective.split(/name them exactly:|named/i)[0];
  if (/\b(?:board|items?|records?)\b/i.test(command)) return;
  return "Do you mean records (items) on a Monday.com board, real users to invite, or AI employees inside Auvantra? For board records, please specify the board name or ID.";
}
