import { createHash } from "node:crypto";
import { z } from "zod";
import { AppError } from "./security";
const schema = z
  .object({
    version: z.string().min(1).max(80),
    tokensPerCredit: z.number().int().positive().max(1000000),
    toolCredits: z.number().int().positive().max(10000),
    modelMultipliers: z
      .record(z.string(), z.number().positive().max(1000))
      .default({}),
  })
  .strict();
export function workCreditPolicy() {
  try {
    const definition = schema.parse(
      process.env.AUVANTRA_WORK_CREDIT_POLICY
        ? JSON.parse(process.env.AUVANTRA_WORK_CREDIT_POLICY)
        : {
            version: "2026-11-08-v2",
            tokensPerCredit: 1000,
            toolCredits: 1,
            modelMultipliers: {},
          },
    );
    const canonical = {
      ...definition,
      modelMultipliers: Object.fromEntries(
        Object.entries(definition.modelMultipliers).sort(([a], [b]) =>
          a.localeCompare(b),
        ),
      ),
    };
    const hash = createHash("sha256")
      .update(JSON.stringify(canonical))
      .digest("hex")
      .slice(0, 16);
    return { id: `${definition.version}:${hash}`, definition: canonical };
  } catch {
    throw new AppError(
      "The work-credit policy is not configured correctly.",
      503,
    );
  }
}
