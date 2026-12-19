import type { GeminiLiveConnection } from "../onboarding/gemini-live.js";

/** A key is one token: no spaces or line breaks, bounded in length. */
const KEY_SHAPE = /^[\x21-\x7e]{1,512}$/;

/**
 * Picks how Live Control reaches its live model. The gateway's own connection
 * is the default. When the computer holds its own key in
 * LIVE_CONTROL_GEMINI_API_KEY, that key is used directly instead: the platform
 * relay only serves computers the platform provisioned for a customer, so a
 * preview or an owned machine needs this. A value that cannot be a key is
 * ignored, never sent.
 */
export function resolveLiveControlModelConnection(
  env: NodeJS.ProcessEnv,
  fallback: GeminiLiveConnection,
): GeminiLiveConnection {
  const key = env.LIVE_CONTROL_GEMINI_API_KEY?.trim() ?? "";
  return KEY_SHAPE.test(key) ? key : fallback;
}
