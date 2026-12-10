"use client";

import { useState, useSyncExternalStore } from "react";
import type { MatrixClient } from "@matrix-os/client";
import { registerShellBanner, registerStudioCommand } from "../studio/registry/index.js";
import { registerShareLinkSource } from "../share/share-link-sources.js";
import { useActivationCelebration } from "./ActivationCelebration.js";
import { useFirstAgentCard } from "./FirstAgentCard.js";
import { useCreditNotices } from "./CreditNotices.js";
import { RunShareDialog } from "./RunShareDialog.js";
import { createGatewayGrowthClient, createGrowthClient } from "./growth-client.js";
import { attachReferralFromFirstTouch } from "./referral-attach.js";

const MAX_LISTENERS = 16;

/**
 * WS-16 Studio registrations (D8, D12): growth surfaces mount from WS-16's own
 * file through WS-3's registries, gated by `studio_v2_growth`.
 * - 81.5 celebration: a shell banner that renders nothing until the platform
 *   confirms the owner's first completed task, then opens its own modal.
 * - 81.4 first-agent card: overlays its corner while eligible.
 * - ⌘K "Start an agent": reopens a dismissed first-agent card (R-FR-4).
 */
export function registerGrowthStudioSurfaces(
  gatewayGrowth = createGatewayGrowthClient(),
  runLinks?: MatrixClient["growth"]["runShares"],
): () => void {
  // The ⌘K reopen bumps this; the card re-reads its state. One number, bounded listeners.
  let firstRunRefresh = 0;
  const refreshListeners = new Set<() => void>();
  function subscribeRefresh(listener: () => void) {
    if (refreshListeners.size >= MAX_LISTENERS) return () => {};
    refreshListeners.add(listener);
    return () => { refreshListeners.delete(listener); };
  }
  function bumpRefresh() {
    firstRunRefresh += 1;
    for (const listener of refreshListeners) listener();
  }

  function useCelebrationContent() {
    const [sharing, setSharing] = useState<string | null>(null);
    const celebration = useActivationCelebration({ client: gatewayGrowth, ...(runLinks ? { onShare: setSharing } : {}) });
    if (sharing && runLinks) {
      return <RunShareDialog key={sharing} client={runLinks} runRef={sharing} onClose={() => setSharing(null)} />;
    }
    return celebration;
  }

  function useCreditContent() {
    return useCreditNotices({ client: gatewayGrowth });
  }

  function useFirstAgentContent() {
    const refreshKey = useSyncExternalStore(subscribeRefresh, () => firstRunRefresh, () => 0);
    return useFirstAgentCard({ client: gatewayGrowth, refreshKey });
  }

  // R-REF-1: a friend who signed up through a referral link attaches it once (platform, same origin).
  void attachReferralFromFirstTouch(createGrowthClient()).catch((error: unknown) => {
    console.warn("[growth] referral attach failed", error instanceof Error ? error.name : "unknown");
  });
  const unregister = [
    registerShellBanner({
      id: "growth-activation-celebration", priority: 10, flag: "studio_v2_growth",
      useContent: useCelebrationContent,
    }),
    registerShellBanner({
      id: "growth-first-agent", priority: 5, flag: "studio_v2_growth",
      useContent: useFirstAgentContent,
    }),
    registerShellBanner({
      id: "growth-credit", priority: 8, flag: "studio_v2_growth",
      useContent: useCreditContent,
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
  if (runLinks) {
    unregister.push(registerShareLinkSource({
      id: "growth-run-pages",
      kind: "run_page",
      label: "Run pages",
      flag: "studio_v2_growth",
      list: ({ signal }) => runLinks.list({}, { signal }),
      async revoke(id) { await runLinks.revoke({ id }); },
    }));
  }
  return () => { for (const off of unregister) off(); };
}
