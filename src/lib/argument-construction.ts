import { z } from "zod";
import { validateToolArguments } from "./workflows/tool-contract";
/** Bounded repair before approval/dispatch. No parameter coercion, aliases or defaults. */
export async function constructArguments(input: {
  json: string;
  schema: unknown;
  resolve?: (args: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>;
  validate: (args: Record<string, unknown>) => void;
  repair: (failure: {
    message: string;
    invalidJson: string;
  }) => Promise<string>;
}) {
  let json = input.json;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      let args = z.record(z.string(), z.unknown()).parse(JSON.parse(json));
      input.validate(args);
      if (input.resolve) {
        args = await input.resolve(args);
      }
      validateToolArguments(input.schema, args);
      return args;
    } catch (error) {
      const repairable =
        error instanceof SyntaxError ||
        error instanceof z.ZodError ||
        (error instanceof Error && /invalid app inputs/.test(error.message));
      if (attempt || !repairable) throw error;
      json = await input.repair({
        message:
          error instanceof Error ? error.message : "Invalid JSON arguments",
        invalidJson: json,
      });
    }
  }
  throw new Error("Argument construction budget reached.");
}
