/** Live verification must never choose a customer because their job is newest. */
export function liveTestIdentity(
  env: Record<string, string | undefined> = process.env,
) {
  const values = [
    "AGENTOS_TEST_ORG_ID",
    "AGENTOS_TEST_USER_ID",
    "AGENTOS_TEST_EMPLOYEE_ID",
  ] as const;
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  for (const key of values)
    if (!env[key] || !uuid.test(env[key]!))
      throw new Error(
        `Set ${key} to an explicit authorized test identity before live reads.`,
      );
  return {
    orgId: env.AGENTOS_TEST_ORG_ID!,
    userId: env.AGENTOS_TEST_USER_ID!,
    employeeId: env.AGENTOS_TEST_EMPLOYEE_ID!,
  };
}
