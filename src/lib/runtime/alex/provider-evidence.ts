import {
  confirmedToolResult,
  validateToolOutput,
} from "../../workflows/tool-contract";
import { ToolError, type Json } from "../effects";
import { cleanData } from "./context";

export function providerEvidence(
  result: {
    successful?: unknown;
    error?: unknown;
    data: unknown;
    log_id?: string | null;
  },
  write: boolean,
  outputSchema: unknown,
) {
  if (!confirmedToolResult(result) || (write && !result.log_id))
    throw new ToolError(502);
  // The executor validates write output for downstream steps after saving the receipt.
  if (!write) validateToolOutput(outputSchema, result.data);
  return {
    summary: cleanData(result.data as Json),
    providerRef: result.log_id ?? undefined,
  };
}
