import type { StudioV2ModuleHandle, StudioV2StartupContext } from "../../server/studio-v2-startup.js";
import { createVoicePreferencesStore } from "../preferences-store.js";
import { createVoiceRuntime } from "./runtime.js";
import { registerVoiceSessionWebSocket } from "./ws.js";

/**
 * WS-14 gateway mounts (spec 2791): `/api/voice/*` and `/ws/voice/session`. Owner
 * only; every route answers 503 while `studio_v2_voice` is off. Listed last in
 * STUDIO_V2_MODULES so it closes first: live sessions get `ended{server_shutdown}`
 * while the rest of the gateway is still up.
 */
export async function startVoiceStudio(ctx: StudioV2StartupContext): Promise<StudioV2ModuleHandle> {
  const configuredOwner = ctx.env.MATRIX_USER_ID;
  const runtime = createVoiceRuntime({
    env: ctx.env as NodeJS.ProcessEnv,
    getPrincipal: (c) => ctx.requirePrincipal(c),
    // A configured owner id must match; local dev has a single principal.
    isOwner: (principal) => !configuredOwner || principal.userId === configuredOwner,
    preferences: createVoicePreferencesStore({ homePath: ctx.homePath }),
  });
  ctx.app.route("/api/voice", runtime.routes);
  registerVoiceSessionWebSocket({ app: ctx.app, upgradeWebSocket: ctx.upgradeWebSocket, runtime });
  return { close: () => runtime.shutdown() };
}
