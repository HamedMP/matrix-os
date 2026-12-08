import type { MiddlewareHandler } from "hono";
import { PLATFORM_FEATURE_FLAGS, type ServerFeatureFlags, type PlatformFeatureFlag } from "../feature-flags/server-flags.js";

/**
 * swarm-stub: featureGate(flag) from WS-2 (`@matrix-os/contracts/public-api` STUDIO_V2_FLAGS,
 * `parseMatrixFlagsEnv`). Same names and rules so the swap is mechanical:
 * - a flag is on only when it and every parent up to `studio_v2` are on;
 * - per flag: `MATRIX_FLAGS` dev override (comma list, `all`, `-name` for off; ignored when NODE_ENV=production), then the
 *   platform PostHog flag, then off (every messaging kill switch is `whenUnknown: false`);
 * - an off gate answers 503 `unavailable`, never 404.
 */
export const MESSAGING_FLAGS = {
  studio_v2: { parent: null, posthog: PLATFORM_FEATURE_FLAGS.studioV2 },
  studio_v2_messaging: { parent: "studio_v2", posthog: PLATFORM_FEATURE_FLAGS.studioV2Messaging },
  messaging_whatsapp_rabbit: { parent: "studio_v2_messaging", posthog: PLATFORM_FEATURE_FLAGS.messagingWhatsappRabbit },
  messaging_telegram_rabbit: { parent: "studio_v2_messaging", posthog: PLATFORM_FEATURE_FLAGS.messagingTelegramRabbit },
  messaging_slack_routes: { parent: "studio_v2_messaging", posthog: PLATFORM_FEATURE_FLAGS.messagingSlackRoutes },
} as const satisfies Record<string, { parent: string | null; posthog: PlatformFeatureFlag }>;
export type MessagingFlag = keyof typeof MESSAGING_FLAGS;
const NAMES = Object.keys(MESSAGING_FLAGS) as MessagingFlag[];
const MAX_ENV_CHARS = 4096;

function isMessagingFlag(name: string): name is MessagingFlag {
  return Object.hasOwn(MESSAGING_FLAGS, name);
}

/** WS-2 `parseMatrixFlagsEnv`, restricted to the flags this gate knows. Unknown names are ignored. */
export function parseMessagingFlagsEnv(value: string | undefined): Partial<Record<MessagingFlag, boolean>> {
  const values: Partial<Record<MessagingFlag, boolean>> = {};
  if (!value) return values;
  for (const raw of value.slice(0, MAX_ENV_CHARS).split(",")) {
    const item = raw.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    if (name === "all") for (const flag of NAMES) values[flag] = !off;
    else if (isMessagingFlag(name)) values[name] = !off;
  }
  return values;
}

export interface MessagingFeatureGate {
  /** `subject` is a Clerk user id or a fixed platform id; never an email. */
  isEnabled(flag: MessagingFlag, subject: string): Promise<boolean>;
  require(flag: MessagingFlag, subject: (c: Parameters<MiddlewareHandler>[0]) => Promise<string | null> | string | null): MiddlewareHandler;
}

export function createMessagingFeatureGate(options: { env: Readonly<Record<string, string | undefined>>; flags?: ServerFeatureFlags }): MessagingFeatureGate {
  // MATRIX_FLAGS is a local-development override only: in production it can never bypass a PostHog kill switch.
  const dev = options.env.NODE_ENV === "production" ? {} : parseMessagingFlagsEnv(options.env.MATRIX_FLAGS);
  async function own(flag: MessagingFlag, subject: string): Promise<boolean> {
    const override = dev[flag];
    if (override !== undefined) return override;
    if (!options.flags?.configured) return false;
    try {
      return (await options.flags.evaluate(MESSAGING_FLAGS[flag].posthog, { distinctId: subject })) === true;
    } catch (error: unknown) {
      console.warn("[messaging] flag evaluation failed", error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  }
  async function isEnabled(flag: MessagingFlag, subject: string): Promise<boolean> {
    let current: MessagingFlag | null = flag;
    for (let depth = 0; current !== null && depth <= NAMES.length; depth++) {
      if (!await own(current, subject)) return false;
      current = MESSAGING_FLAGS[current].parent;
    }
    return true;
  }
  return {
    isEnabled,
    require(flag, subject) {
      return async (c, next) => {
        const id = await subject(c);
        if (!id || !await isEnabled(flag, id)) return c.json({ error: "unavailable" }, 503);
        await next();
      };
    },
  };
}
