import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Viewer } from "./types";
import type { PolicyResult } from "./intent-policy";
type Scope = {
  user: Viewer;
  task: string;
  intents: Map<string, Promise<PolicyResult>>;
};
export const modelScope = new AsyncLocalStorage<Scope>();

/** Bind after authenticated request or worker identity lookup in its async continuation. */
export function bindModelScope(
  user: Viewer,
  task: string = crypto.randomUUID(),
) {
  modelScope.enterWith({ user, task, intents: new Map() });
}
