import { classification, type Authority } from "../validator";
import { hash } from "../effects";
import type { Capability } from "./router";
import { cleanText } from "./context";

type CapabilityInfo = { tool: string; effect: string; approval: boolean };
type Account = {
  toolkit: string;
  label: string;
  examples: CapabilityInfo[];
  capabilities: CapabilityInfo[];
  available: number;
};
const cache = new Map<
  string,
  { fingerprint: string; accounts: Account[]; until: number }
>();

export function workspaceCapabilities(
  org: string,
  user: string,
  agent: string,
  authority: Authority,
  tools: Capability[],
  sensitive: (c: Capability) => boolean,
) {
  if (org !== authority.org) throw new Error("Workspace access changed");
  const accounts =
    authority.accounts ??
    tools.map((t) => ({
      account: t.account,
      label: t.accountLabel,
      toolkit: t.toolkit,
    }));
  const unique = [
    ...new Map(
      accounts.map((a) => [JSON.stringify([a.toolkit, a.account]), a]),
    ).values(),
  ].sort(
    (a, b) =>
      a.toolkit.localeCompare(b.toolkit) || a.account.localeCompare(b.account),
  );
  const descriptors = tools.map((t) => ({
    account: t.account,
    toolkit: t.toolkit,
    tool: t.tool,
    effect: classification(t),
    approval: classification(t) !== "READ" || sensitive(t),
  }));
  const key = JSON.stringify([org, user, agent]),
    fingerprint = hash([unique, descriptors]);
  const saved = cache.get(key);
  if (saved?.fingerprint === fingerprint && saved.until > Date.now())
    return saved.accounts;
  const rows = unique.map((a) => {
    const available = descriptors
      .filter((t) => t.account === a.account && t.toolkit === a.toolkit)
      .map(({ tool, effect, approval }) => ({ tool, effect, approval }));
    const examples = ["READ", "WRITE", "UNKNOWN"]
      .flatMap((effect) =>
        available.filter((t) => t.effect === effect).slice(0, 2),
      )
      .map(({ tool, effect, approval }) => ({ tool, effect, approval }));
    return {
      toolkit: a.toolkit,
      label: cleanText(a.label).slice(0, 100),
      available: available.length,
      examples,
      capabilities: available,
    };
  });
  if (!saved && cache.size >= 128) cache.delete(cache.keys().next().value!);
  cache.set(key, { fingerprint, accounts: rows, until: Date.now() + 30000 });
  return rows;
}

export function capabilityPage(
  accounts: Account[],
  page = 1,
  toolkit?: string,
) {
  const rows = accounts.filter((a) => !toolkit || a.toolkit === toolkit);
  const start = (page - 1) * 8;
  return {
    totalAccounts: rows.length,
    toolkits: [...new Set(rows.map((a) => a.toolkit))],
    accounts: rows
      .slice(start, start + 8)
      .map(({ capabilities, ...summary }) => summary),
    more: start + 8 < rows.length,
  };
}

export function listCapabilities(
  accounts: Account[],
  page = 1,
  toolkit?: string,
) {
  const rows = accounts
    .filter((a) => !toolkit || toolkit === a.toolkit)
    .flatMap((a) =>
      a.capabilities.map((c) => ({
        toolkit: a.toolkit,
        account: a.label,
        ...c,
      })),
    );
  const start = (page - 1) * 20;
  return {
    total: rows.length,
    capabilities: rows.slice(start, start + 20),
    more: start + 20 < rows.length,
  };
}
