import { defineStudioV2Port, type StudioV2ModuleContext, type StudioV2ModuleHandle } from "../../server/studio-v2-startup.js";
import { createVoicePreferencesStore } from "../preferences-store.js";
import { createVoiceRuntime, type VoiceRuntime } from "./runtime.js";
import { registerVoiceSessionWebSocket } from "./ws.js";

/**
 * The gateway-internal voice ports for other Studio v2 modules (WS-7 Her onboarding,
 * WS-12 interviews): `registerBrief`, `say`, `note`, `onInterviewAnswer`,
 * `openForRespondent`. Read with `ctx.ports.get(VOICE_INTERVIEW_PORT)` at request
 * time; null when voice did not start, so callers fail closed.
 */
export type VoiceInterviewPorts = Pick<VoiceRuntime, "registerBrief" | "say" | "note" | "onInterviewAnswer" | "openForRespondent">;
export const VOICE_INTERVIEW_PORT = defineStudioV2Port<VoiceInterviewPorts>("ws14.voice-interview");
/** WS-2's feature gate (D25); the token is defined by WS-2, mirrored here by id and shape. */
const FEATURE_GATE_PORT = defineStudioV2Port<{ isEnabled(flag: string): Promise<boolean> }>("public-api.featureGate");

/**
 * WS-14 gateway mounts (spec 2791): `/api/voice/*` and `/ws/voice/session`. Owner
 * only; every route answers 503 while `studio_v2_voice` is off. Listed last in
 * STUDIO_V2_MODULES so it closes first: live sessions get `ended{server_shutdown}`
 * while the rest of the gateway is still up.
 */
export async function startVoiceStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const configuredOwner = ctx.env.MATRIX_USER_ID;
  const runtime = createVoiceRuntime({
    env: ctx.env as NodeJS.ProcessEnv,
    getPrincipal: (c) => ctx.requirePrincipal(c),
    // A configured owner id must match; local dev has a single principal.
    isOwner: (principal) => !configuredOwner || principal.userId === configuredOwner,
    preferences: createVoicePreferencesStore({ homePath: ctx.homePath }),
    featureGate: () => ctx.ports.get(FEATURE_GATE_PORT),
  });
  // Fallible steps first, routes last: Hono cannot unmount a route if a later step throws.
  try {
    ctx.ports.provide(VOICE_INTERVIEW_PORT, {
      registerBrief: runtime.registerBrief, say: runtime.say, note: runtime.note,
      onInterviewAnswer: runtime.onInterviewAnswer, openForRespondent: runtime.openForRespondent,
    });
  } catch (error: unknown) {
    runtime.shutdown();
    throw error;
  }
  ctx.app.route("/api/voice", runtime.routes);
  registerVoiceSessionWebSocket({ app: ctx.app, upgradeWebSocket: ctx.upgradeWebSocket, runtime });
  return { close: () => runtime.shutdown() };
}
