import { isStudioV2Flag } from "@matrix-os/contracts/public-api";
import { defineStudioV2Port, type StudioV2Module } from "../server/studio-v2-startup.js";
import { createFeatureGate } from "./feature-gate.js";

/** What other modules read flags through (D25): env kill switch → MATRIX_FLAGS → the owner's PostHog snapshot → off. */
export interface PublicApiFeatureGatePort { isEnabled(flag: string): Promise<boolean> }
export const PUBLIC_API_FEATURE_GATE_PORT = defineStudioV2Port<PublicApiFeatureGatePort>("public-api.featureGate");

/** ws2-public-api: provides the real Studio v2 feature gate to every module (spec 2773 F1). */
export const publicApiStudioModule: StudioV2Module = {
  id: "ws2-public-api",
  async start(ctx) {
    const gate = createFeatureGate({
      env: ctx.env,
      platformInternalUrl: ctx.env.PLATFORM_INTERNAL_URL,
      upgradeToken: ctx.env.UPGRADE_TOKEN,
      handle: ctx.handle ?? ctx.env.MATRIX_HANDLE,
    });
    ctx.ports.provide(PUBLIC_API_FEATURE_GATE_PORT, {
      // An unknown flag is off, never an error.
      isEnabled: async (flag) => isStudioV2Flag(flag) && gate.isEnabled(flag),
    });
  },
};
