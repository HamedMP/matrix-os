/**
 * Delivery of a verified Linear event to the owner's main computer (spec 2730
 * "Failure modes"): a new agent session is acknowledged by the platform itself
 * within Linear's 10-second window, the event is relayed with wake, and when
 * the main computer stays unreachable for 60 s the session gets an `error`
 * activity, so Linear never marks the agent unresponsive because a computer
 * was asleep. Work runs in the background, bounded and drained on shutdown:
 * `close()` refuses new events but lets accepted ones finish (relay and error
 * activity included), since their webhook was already acknowledged and
 * receipted. The drain is bounded by the 60 s unreachable deadline.
 */
import { createHash } from "node:crypto";
import type { FactoryRelayMessageOf } from "@matrix-os/contracts/factory";
import type { LinearActorResolver } from "./actors.js";
import type { LinearActivityKind, LinearAgentApi } from "./api.js";
import type { LinearInstallationRow } from "./repository.js";
import type { LinearTokenSource } from "./tokens.js";
import type { NormalizedLinearEvent } from "./webhook.js";

export type LinearEventMessage = FactoryRelayMessageOf<"linear.event">;

/** Fixed copy (spec "Error policy"). */
export const LINEAR_COPY = {
  received: "Received. Routing to your factory.",
  unreachable: "Your Matrix computer could not be reached, so the factory did not get this. Try again in a few minutes.",
} as const;

export const LINEAR_UNREACHABLE_AFTER_MS = 60_000;
const MAX_IN_FLIGHT = 256;
const RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 15_000] as const;

/** Relay to the owner's primary computer with wake; returns the target's status (or 503 when unreachable). */
export type RelayToMain = (input: { ownerId: string; message: LinearEventMessage; signal: AbortSignal }) => Promise<{ status: number }>;

/** Linear accepts a caller-chosen UUID for an activity, which makes every retry of the same activity idempotent. */
export function stableLinearUuid(...parts: string[]): string {
  const hash = createHash("sha256").update(JSON.stringify(["matrix-factory-linear", ...parts])).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x40;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface LinearForwarder {
  /** False when at capacity; the webhook then answers 503 so Linear retries later. */
  accept(event: NormalizedLinearEvent, installation: LinearInstallationRow): boolean;
  hasCapacity(): boolean;
  close(): Promise<void>;
  /** Settles when every accepted event finished (tests). */
  idle(): Promise<void>;
}

export function createLinearForwarder(options: {
  api: LinearAgentApi;
  tokens: LinearTokenSource;
  relayToMain: RelayToMain;
  /** Resolves the author to a Matrix actor id; omitted, every author is forwarded as unknown (null). */
  actors?: LinearActorResolver;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  unreachableAfterMs?: number;
}): LinearForwarder {
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref?.(); }));
  const unreachableAfter = options.unreachableAfterMs ?? LINEAR_UNREACHABLE_AFTER_MS;
  const active = new Set<Promise<void>>();
  let closed = false;

  async function activity(installation: LinearInstallationRow, sessionId: string, kind: LinearActivityKind, body: string, key: string) {
    try {
      const accessToken = await options.tokens.accessToken(installation);
      await options.api.createActivity({ accessToken, sessionId, kind, body, activityId: stableLinearUuid(installation.organization_id, key) });
    } catch (error) {
      console.warn("[factory-linear] activity failed", kind, error instanceof Error ? error.name : "UnknownError");
    }
  }

  async function relay(event: NormalizedLinearEvent, installation: LinearInstallationRow): Promise<boolean> {
    // The coordinator decides membership from this Matrix actor (null: not a known member), as for Slack.
    const actorId = options.actors ? await options.actors.resolve(installation, event.payload.author) : null;
    const message: LinearEventMessage = {
      type: "linear.event", eventId: event.eventId, kind: event.kind, organizationId: event.organizationId,
      receivedAt: now().toISOString(), payload: { ...event.payload, actorId },
    };
    const deadline = now().getTime() + unreachableAfter;
    for (let attempt = 0; ; attempt += 1) {
      const remaining = deadline - now().getTime();
      if (remaining <= 0) return false;
      let status: number;
      try {
        ({ status } = await options.relayToMain({ ownerId: installation.owner_id, message, signal: AbortSignal.timeout(Math.min(remaining, unreachableAfter)) }));
      } catch (error) {
        console.warn("[factory-linear] relay failed", error instanceof Error ? error.name : "UnknownError");
        status = 503;
      }
      // Delivered, or refused by the coordinator for good (not a reachability problem).
      if (status < 500 && ![404, 408, 429].includes(status)) {
        if (status >= 300) console.warn("[factory-linear] coordinator refused event", status);
        return true;
      }
      const wait = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]!;
      if (deadline - now().getTime() <= wait) return false;
      await sleep(wait);
    }
  }

  async function process(event: NormalizedLinearEvent, installation: LinearInstallationRow): Promise<void> {
    const sessionId = event.payload.sessionId;
    if (event.kind === "session.created" && sessionId) {
      // Acknowledged by the platform before any relay, so a sleeping computer never misses Linear's
      // window; the API call itself is bounded by its 10 s timeout.
      await activity(installation, sessionId, "thought", LINEAR_COPY.received, `${event.eventId}:ack`);
    }
    const delivered = await relay(event, installation);
    if (!delivered && sessionId) {
      await activity(installation, sessionId, "error", LINEAR_COPY.unreachable, `${event.eventId}:unreachable`);
    } else if (!delivered) {
      console.warn("[factory-linear] event not delivered", event.kind);
    }
  }

  return {
    accept(event, installation) {
      if (closed || active.size >= MAX_IN_FLIGHT) return false;
      const task = process(event, installation)
        .catch((error: unknown) => console.warn("[factory-linear] forward failed", error instanceof Error ? error.name : "UnknownError"))
        .finally(() => active.delete(task));
      active.add(task);
      return true;
    },
    hasCapacity: () => !closed && active.size < MAX_IN_FLIGHT,
    async close() {
      closed = true;
      await Promise.allSettled([...active]);
    },
    async idle() {
      while (active.size > 0) await Promise.allSettled([...active]);
    },
  };
}
