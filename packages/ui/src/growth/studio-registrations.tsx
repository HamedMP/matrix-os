"use client";

import { useState, useSyncExternalStore } from "react";
import { registerShellBanner, registerStudioCommand } from "../studio/registry/index.js";
import { ActivationCelebration } from "./ActivationCelebration.js";
import { FirstAgentCard } from "./FirstAgentCard.js";
import { CreditNotices } from "./CreditNotices.js";
import { RunShareDialog } from "./RunShareDialog.js";
import { createGatewayGrowthClient, createGrowthClient } from "./growth-client.js";
import { attachReferralFromFirstTouch } from "./referral-attach.js";

/**
 * WS-16 Studio registrations (D8, D12): growth surfaces mount from WS-16's own
 * file through WS-3's registries, gated by `studio_v2_growth`.
 * - 81.5 celebration: a shell banner that renders nothing until the platform
 *   confirms the owner's first completed task, then opens its own modal.
 * - 81.4 first-agent card: overlays its corner while eligible.
 * - ⌘K "Start an agent": reopens a dismissed first-agent card (R-FR-4).
 */
const gatewayGrowth = createGatewayGrowthClient();

// The ⌘K reopen bumps this; the card re-reads its state. One number, bounded listeners.
let firstRunRefresh = 0;
const refreshListeners = new Set<() => void>();
const MAX_LISTENERS = 16;
function subscribeRefresh(listener: () => void) {
  if (refreshListeners.size >= MAX_LISTENERS) return () => {};
  refreshListeners.add(listener);
  return () => { refreshListeners.delete(listener); };
}
function bumpRefresh() {
  firstRunRefresh += 1;
  for (const listener of refreshListeners) listener();
}

function GrowthCelebrationBanner() {
  const [sharing, setSharing] = useState<string | null>(null);
  return (
    <>
      <ActivationCelebration client={gatewayGrowth} onShare={setSharing} />
      {sharing ? <RunShareDialog client={gatewayGrowth} runRef={sharing} onClose={() => setSharing(null)} /> : null}
    </>
  );
}

function GrowthCreditBanner() {
  // Checkout, provider settings and Starter upgrade belong to WS-15; until their
  // hosts pass actions, those rows are disabled with copy (81.8 error state).
  return <CreditNotices client={gatewayGrowth} />;
}

function GrowthFirstAgentBanner() {
  const refreshKey = useSyncExternalStore(subscribeRefresh, () => firstRunRefresh, () => 0);
  return <FirstAgentCard client={gatewayGrowth} refreshKey={refreshKey} />;
}

export function registerGrowthStudioSurfaces(): () => void {
  // R-REF-1: a friend who signed up through a referral link attaches it once (platform, same origin).
  void attachReferralFromFirstTouch(createGrowthClient()).catch((error: unknown) => {
    console.warn("[growth] referral attach failed", error instanceof Error ? error.name : "unknown");
  });
  const unregister = [
    registerShellBanner({
      id: "growth-activation-celebration", priority: 10, flag: "studio_v2_growth",
      useVisible: () => true, component: GrowthCelebrationBanner,
    }),
    registerShellBanner({
      id: "growth-first-agent", priority: 5, flag: "studio_v2_growth",
      useVisible: () => true, component: GrowthFirstAgentBanner,
    }),
    registerShellBanner({
      id: "growth-credit", priority: 8, flag: "studio_v2_growth",
      useVisible: () => true, component: GrowthCreditBanner,
    }),
    registerStudioCommand({
      id: "growth-start-agent", title: "Start an agent", group: "Agents", flag: "studio_v2_growth",
      keywords: ["first", "opencode", "claude", "codex"],
      run: () => {
        gatewayGrowth.reopenFirstRun().then(bumpRefresh).catch((error: unknown) => {
          console.warn("[growth] reopen first-run failed", error instanceof Error ? error.name : "unknown");
        });
      },
    }),
  ];
  return () => { for (const off of unregister) off(); };
}
