import "server-only";
import { geminiRuntime } from "./gemini/runtime";
import { createManagedGemini } from "./gemini/router";
export async function geminiConfig(onActivity?: (text: string) => void) {
  const { scheduler, routes } = await geminiRuntime();
  return createManagedGemini(scheduler, routes, onActivity);
}
export { geminiError } from "./gemini-error";
