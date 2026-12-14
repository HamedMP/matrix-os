import type { Hono } from "hono";
import type { Kysely } from "kysely";

import { createActionTokenStore, createDeviceStore } from "./action-tokens.js";
import type { ApprovalDecisionPort } from "./approval-port.js";
import { createPushDecorator, type DecoratePushInput, type PushApprovalFacts, type PushDecoration } from "./decorate-push.js";
import { createMobileFeatureGate, type MobileFeatureGate, type PlatformFlagReader } from "./feature-gate.js";
import { createRateLimiter } from "./rate-limit.js";
import { registerMobileRoutes, registerUnavailableMobileRoutes } from "./routes.js";
import { bootstrapMobileDatabase, type MobileDatabase } from "./schema.js";

const TOKEN_SWEEP_MS = 10 * 60 * 1000;
const DEVICE_SWEEP_MS = 60 * 60 * 1000;
const RATE_SWEEP_MS = 60 * 1000;

export interface MobileServicesOptions {
  ownerDb: Kysely<unknown> | null;
  /** WS-4's single approval writer; null until it lands (actions answer 503). */
  approvals?: () => ApprovalDecisionPort | null;
  ownerIds: readonly string[];
  // swarm-stub: WS-4 resolves the structured approval behind an attention push; until then every push is plain.
  resolveApproval?: (attention: unknown) => Promise<PushApprovalFacts | null>;
  handle?: string;
  runtimeSlot?: string;
  gate?: MobileFeatureGate;
  /** WS-2's flag reader (PostHog via the platform snapshot), read at call time. */
  flags?: () => PlatformFlagReader | null;
  now?: () => number;
}

export interface MobileServices {
  register(app: Hono): void;
  /** The push composer's hook; never throws (a failure falls back to a plain push). */
  decoratePush(input: DecoratePushInput): Promise<PushDecoration>;
  /** The push adapter's per-device hook: resolves the approval, then decorates. */
  decorateAttention(input: { ownerId: string; pushToken: string; attention: unknown }): Promise<PushDecoration>;
  close(): Promise<void>;
  ready: Promise<boolean>;
}

/** Studio v2 mobile on the gateway (spec 2794 §7): schema, routes, push decoration, sweepers. */
export function createMobileServices(options: MobileServicesOptions): MobileServices {
  const now = options.now ?? Date.now;
  const gate = options.gate ?? createMobileFeatureGate(process.env, options.flags);
  const db = options.ownerDb as Kysely<MobileDatabase> | null;
  const perToken = createRateLimiter({ limit: 10, windowMs: 60_000, now });
  const perOwner = createRateLimiter({ limit: 60, windowMs: 60_000, now });
  const timers: ReturnType<typeof setInterval>[] = [];
  let closed = false;
  let available = false;

  const tokens = db ? createActionTokenStore({ db, now }) : null;
  const devices = db ? createDeviceStore({ db, now }) : null;
  const threadId = options.handle ? `${options.handle}:${options.runtimeSlot ?? "primary"}` : undefined;
  const decorator = tokens && devices ? createPushDecorator({ tokens, devices, gate, threadId, now }) : null;

  const ready = (async () => {
    if (!db) {
      console.error("[mobile] owner database unavailable; mobile actions are off");
      return false;
    }
    try {
      await bootstrapMobileDatabase(db);
      available = !closed;
      return available;
    } catch (error: unknown) {
      console.error("[mobile] schema bootstrap failed", error instanceof Error ? error.name : typeof error);
      return false;
    }
  })();

  if (tokens && devices) {
    const sweep = (label: string, run: () => Promise<number>) => () => {
      if (!available) return;
      void run().catch((error: unknown) => console.warn(`[mobile] ${label} sweep failed`, error instanceof Error ? error.name : typeof error));
    };
    timers.push(setInterval(sweep("token", tokens.sweep), TOKEN_SWEEP_MS));
    timers.push(setInterval(sweep("device", devices.sweepOrphans), DEVICE_SWEEP_MS));
    timers.push(setInterval(() => { perToken.sweep(); perOwner.sweep(); }, RATE_SWEEP_MS));
    for (const timer of timers) timer.unref?.();
  }

  async function decoratePush(input: DecoratePushInput): Promise<PushDecoration> {
    const plain: PushDecoration = threadId ? { threadId } : {};
    if (!decorator || closed || !available) return plain;
    try {
      return await decorator(input);
    } catch (error: unknown) {
      console.warn("[mobile] push decoration failed; sending a plain push", error instanceof Error ? error.name : typeof error);
      return plain;
    }
  }

  return {
    ready,
    decoratePush,
    async decorateAttention({ ownerId, pushToken, attention }) {
      let approval: PushApprovalFacts | null = null;
      try {
        approval = (await options.resolveApproval?.(attention)) ?? null;
      } catch (error: unknown) {
        console.warn("[mobile] approval lookup failed; sending a plain push", error instanceof Error ? error.name : typeof error);
      }
      return decoratePush({ ownerId, pushToken, approval });
    },
    register(app: Hono) {
      if (!tokens || !devices) {
        console.error("[mobile] owner database unavailable; mobile routes answer 503");
        registerUnavailableMobileRoutes(app);
        return;
      }
      registerMobileRoutes(app, {
        tokens,
        devices,
        approvals: options.approvals ?? (() => null),
        gate,
        perToken,
        perOwner,
        ownerIds: options.ownerIds,
        isClosed: () => closed || !available,
        now,
      });
    },
    async close() {
      closed = true;
      available = false;
      for (const timer of timers) clearInterval(timer);
      timers.length = 0;
      perToken.clear();
      perOwner.clear();
    },
  };
}
