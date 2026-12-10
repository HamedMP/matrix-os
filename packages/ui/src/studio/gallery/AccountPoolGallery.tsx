import { useMemo } from "react";
import { AccountPoolSchema, type AccountPool, type PoolHarness, type PoolMember } from "@matrix-os/contracts/ai-accounts";
import { AccountPoolCard } from "../../ai-accounts/AccountPoolCard.js";
import type { AccountObservation } from "../../ai-accounts/AccountQuotaList.js";
import { PoolConflictError, type AccountPoolClient } from "../../ai-accounts/pool-client.js";

const sources = [
  ["personal", "Claude Max · personal", "anthropic", "personal_subscription"],
  ["work", "Claude Pro · work", "anthropic", "team_seat"],
  ["chatgpt", "ChatGPT Pro", "openai", "personal_subscription"],
  ["credit", "Matrix AI credit", "matrix", "matrix_credit"],
  ["key", "OpenRouter key", "openrouter", "api_key"],
] as const;

const observations: Record<string, AccountObservation> = {
  personal: { harnesses: ["claude"], inUseBy: 4, windows: [{ label: "5h", percent: 82, detail: "82% · resets in 1h 12m" }, { label: "week", percent: 46, detail: "46%" }] },
  work: { fallbackDetail: "Opus 5 · same model", windows: [{ label: "5h", percent: 34, detail: "34%" }, { label: "week", percent: 20, detail: "20%" }] },
  chatgpt: { harnesses: ["codex"], inUseBy: 3, windows: [{ label: "5h", percent: 61, detail: "61%" }, { label: "week", percent: 72, detail: "72%" }] },
  credit: { fallbackDetail: "DeepSeek V4.1 Flash · $7.40 left", windows: [{ label: "Balance", percent: 74, detail: "$7.40 of $10 left", showLabel: false }] },
  key: { inUseBy: 0, harnesses: ["opencode", "pi"], fallbackDetail: "Opus 5 · pay as you go", windows: [{ label: "Monthly usage", percent: 12, detail: "$12.10 this month", showLabel: false }] },
};

function galleryClient(): AccountPoolClient {
  const pools = new Map<PoolHarness, AccountPool>();
  function read(harness: PoolHarness) {
    return pools.get(harness) ?? AccountPoolSchema.parse({
      // Figma 5.5's default: Ask me (auto-switch is opt-in, t14m/Hamed).
      revision: 1, harness, onLimit: "ask", autoContinue: true, midTaskAutoSwitch: false,
      members: harness === "claude" ? sources.map(([accountRef, label, provider, kind], position) => ({
        id: crypto.randomUUID(), harness, accountRef, label, provider, kind, position,
        enabled: true, autoSwitchTarget: kind !== "personal_subscription",
      })) : [],
    });
  }
  function get(harness: PoolHarness) {
    const pool = read(harness);
    pools.set(harness, pool);
    return pool;
  }
  return {
    async get(harness) { return get(harness); },
    async candidates() {
      return [{ accountRef: "team", label: "Team API key", provider: "matrix", kind: "api_key" }];
    },
    async update(update) {
      const current = get(update.harness);
      if (current.revision !== update.baseRevision) throw new PoolConflictError();
      const members: PoolMember[] = update.members.map((member, position) => ({
        ...member, id: current.members.find(old => old.accountRef === member.accountRef)?.id ?? crypto.randomUUID(),
        harness: update.harness, position, autoSwitchTarget: member.kind !== "personal_subscription",
      }));
      const next = { ...current, members, onLimit: update.onLimit, autoContinue: update.autoContinue,
        midTaskAutoSwitch: update.midTaskAutoSwitch ?? current.midTaskAutoSwitch, revision: current.revision + 1 };
      pools.set(update.harness, next);
      return next;
    },
    async remove(id) {
      for (const [harness, pool] of pools) {
        if (pool.members.some(member => member.id === id)) pools.set(harness, {
          ...pool, revision: pool.revision + 1,
          members: pool.members.filter(member => member.id !== id).map((member, position) => ({ ...member, position })),
        });
      }
    },
  };
}

export function AccountPoolGallery() {
  const client = useMemo(galleryClient, []);
  return <section aria-label="5.5 Account subscriptions"><AccountPoolCard client={client} observations={observations} midTaskSwitchAvailable /></section>;
}
