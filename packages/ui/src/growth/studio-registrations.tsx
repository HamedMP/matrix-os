"use client";

import { registerShellBanner } from "../studio/registry/index.js";
import { ActivationCelebration } from "./ActivationCelebration.js";
import { createGatewayGrowthClient } from "./growth-client.js";

/**
 * WS-16 Studio registrations (D8): growth surfaces mount from WS-16's own file
 * through WS-3's registries, gated by `studio_v2_growth`. The celebration is a
 * shell banner that renders nothing until the platform confirms the owner's
 * first completed task, then opens its own modal (81.5).
 *
 * Call once from the Studio composition; returns the unregister function.
 */
const gatewayGrowth = createGatewayGrowthClient();

function GrowthCelebrationBanner() {
  return <ActivationCelebration client={gatewayGrowth} />;
}

export function registerGrowthStudioSurfaces(): () => void {
  const unregister = [
    registerShellBanner({
      id: "growth-activation-celebration", priority: 10, flag: "studio_v2_growth",
      useVisible: () => true, component: GrowthCelebrationBanner,
    }),
  ];
  return () => { for (const off of unregister) off(); };
}
