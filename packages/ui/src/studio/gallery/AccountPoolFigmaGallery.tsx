import { useMemo } from "react";
import { AccountPoolSchema, type AccountPool } from "@matrix-os/contracts/ai-accounts";
import { AccountPoolCard } from "../../ai-accounts/AccountPoolCard.js";
import type { AccountObservation } from "../../ai-accounts/AccountQuotaList.js";
import type { AccountPoolClient } from "../../ai-accounts/pool-client.js";

/**
 * Figma 34.11 (revised `3148:94294`) with the readings hosted data can't seed yet: a personal subscription at its 5h
 * limit with a local cooldown (Reset now), a team seat at 41% (Next), and Matrix AI credit's spend today.
 */
const resetAt = () => new Date(Date.now() + (2 * 60 + 14) * 60_000).toISOString();

function figmaPool(): AccountPool {
  return AccountPoolSchema.parse({
    revision: 1, harness: "claude", onLimit: "ask", autoContinue: false, offerResumeOnAnotherAccount: true, askBeforePayAsYouGo: true,
    members: [
      { id: "11111111-1111-4111-8111-111111111111", harness: "claude", accountRef: "personal-max", label: "Personal Max", provider: "anthropic",
        kind: "personal_subscription", position: 0, enabled: true, autoSwitchTarget: false,
        observedLimit: { id: "21111111-1111-4111-8111-111111111111", observedAt: new Date().toISOString(), cooldownUntil: resetAt() } },
      { id: "11111111-1111-4111-8111-111111111112", harness: "claude", accountRef: "finna-team", label: "finna.ai Team", provider: "anthropic",
        kind: "team_seat", position: 1, enabled: true, autoSwitchTarget: true },
      { id: "11111111-1111-4111-8111-111111111113", harness: "claude", accountRef: "matrix-ai-credit", label: "Matrix AI credit", provider: "matrix",
        kind: "matrix_credit", position: 2, enabled: true, autoSwitchTarget: true },
    ],
  });
}

const observations = (): Record<string, AccountObservation> => ({
  "personal-max": { windows: [{ label: "5h", percent: 100, detail: "100%", resetsAt: resetAt() }] },
  "finna-team": { windows: [{ label: "5h", percent: 41, detail: "41%" }] },
  "matrix-ai-credit": { windows: [], fallbackDetail: "$12.00 today", fallbackDetailHint: "Since 00:00 UTC" },
});

function figmaClient(): AccountPoolClient {
  const pool = figmaPool();
  return {
    async get() { return pool; },
    async candidates() { return []; },
    async update() { return pool; },
    async remove() { return undefined; },
    async resetLimit(memberId, observationId) { return { memberId, observationId, resetAt: new Date().toISOString() }; },
  };
}

export function AccountPoolFigmaGallery() {
  const client = useMemo(figmaClient, []);
  const readings = useMemo(observations, []);
  return <section aria-label="34.11 Account pool (Figma readings)"><AccountPoolCard client={client} observations={readings} /></section>;
}
