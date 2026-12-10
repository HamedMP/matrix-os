import { defineStudioV2Port, type StudioV2ModuleContext, type StudioV2ModuleHandle } from "../server/studio-v2-startup.js";
import { voiceOwnerFence } from "../voice/live/studio.js";
import { createListeningPortsLister, createStudioPortsRoutes } from "./listening-ports.js";

/** Same id and shape as WS-2's feature gate (D25). */
const FEATURE_GATE_PORT = defineStudioV2Port<{ isEnabled(flag: string): Promise<boolean> }>("public-api.featureGate");
const MAX_FLAGS_LENGTH = 4_096;

/** Studio v2 program flag; the MATRIX_FLAGS stub fails closed while no gate is provided. */
export function studioV2FlagOn(ctx: StudioV2ModuleContext): () => Promise<boolean> {
  return async () => {
    const gate = ctx.ports.get(FEATURE_GATE_PORT);
    if (gate) return gate.isEnabled("studio_v2");
    const flags = new Set((ctx.env.MATRIX_FLAGS ?? "").slice(0, MAX_FLAGS_LENGTH).split(/[\s,]+/).map((flag) => flag.trim().toLowerCase()));
    return flags.has("all") || flags.has("studio_v2");
  };
}

/** Figma 17.3 Ports: `GET /api/studio/ports` for the status bar and the Browser preview. Owner only. */
export async function startStudioPortsStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const isOwner = voiceOwnerFence(ctx);
  ctx.app.route("/", createStudioPortsRoutes({
    principal: (c) => ctx.optionalPrincipal(c),
    isOwner,
    flagOn: studioV2FlagOn(ctx),
    list: createListeningPortsLister(),
  }));
  return {};
}
