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
 *
 * Durability and order: the route stores every acknowledged event in the
 * outbox before answering Linear, and the forwarder clears it only once the
 * event was delivered or answered as unreachable, so a crash mid-delivery
 * leaves it for recovery. Events of one agent session are relayed in the
 * order they were received (a follow-up prompt waits for the session's
 * `created` event to reach the coordinator), on this instance and across
 * instances; the platform's acknowledgement of a new session never waits.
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
/** An event waits at most this long for an earlier event of its session before relaying anyway. */
export const LINEAR_ORDER_WAIT_MS = 120_000;
const ORDER_POLL_MS = 1_000;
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

/** The durable side of delivery (the event receipts table). */
export interface LinearDeliveryOutbox {
  complete(organizationId: string, eventId: string): Promise<void>;
  hasEarlierPending(organizationId: string, sessionId: string, eventId: string): Promise<boolean>;
}

export interface LinearForwarder {
  /** False when at capacity; the webhook then answers 503 so Linear retries later. */
  accept(event: NormalizedLinearEvent, installation: LinearInstallationRow): boolean;
  /** Whether this instance is delivering the event now (recovery skips it). */
  holds(organizationId: string, eventId: string): boolean;
  hasCapacity(): boolean;
  close(): Promise<void>;
  /** Settles when every accepted event finished (tests). */
  idle(): Promise<void>;
}

export function createLinearForwarder(options: {
  api: LinearAgentApi;
  tokens: LinearTokenSource;
  relayToMain: RelayToMain;
  outbox: LinearDeliveryOutbox;
  /** Resolves the author to a Matrix actor id; omitted, every author is forwarded as unknown (null). */
  actors?: LinearActorResolver;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  unreachableAfterMs?: number;
}): LinearForwarder {
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref?.(); }));
  const unreachableAfter = options.unreachableAfterMs ?? LINEAR_UNREACHABLE_AFTER_MS;
  const active = new Map<string, Promise<void>>();
  /** The last accepted event of each agent session on this instance; entries leave when that event settles. */
  const sessionTails = new Map<string, Promise<void>>();
  let closed = false;
  const keyOf = (organizationId: string, eventId: string) => JSON.stringify([organizationId, eventId]);

  /** True once Linear accepted the activity. */
  async function activity(installation: LinearInstallationRow, sessionId: string, kind: LinearActivityKind, body: string, key: string): Promise<boolean> {
    try {
      const accessToken = await options.tokens.accessToken(installation);
      await options.api.createActivity({ accessToken, sessionId, kind, body, activityId: stableLinearUuid(installation.organization_id, key) });
      return true;
    } catch (error) {
      console.warn("[factory-linear] activity failed", kind, error instanceof Error ? error.name : "UnknownError");
      return false;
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

  /** Wait (bounded) until no earlier event of the session is pending on any instance. */
  async function inSessionOrder(event: NormalizedLinearEvent, sessionId: string, previous: Promise<void> | undefined): Promise<void> {
    await previous;
    const until = now().getTime() + LINEAR_ORDER_WAIT_MS;
    while (await options.outbox.hasEarlierPending(event.organizationId, sessionId, event.eventId)) {
      if (now().getTime() + ORDER_POLL_MS > until) {
        console.warn("[factory-linear] earlier session event still pending; relaying out of order", event.kind);
        return;
      }
      await sleep(ORDER_POLL_MS);
    }
  }

  async function process(event: NormalizedLinearEvent, installation: LinearInstallationRow, previous: Promise<void> | undefined): Promise<void> {
    const sessionId = event.payload.sessionId;
    if (event.kind === "session.created" && sessionId) {
      // Acknowledged by the platform before any relay, so a sleeping computer never misses Linear's
      // window; the API call itself is bounded by its 10 s timeout.
      await activity(installation, sessionId, "thought", LINEAR_COPY.received, `${event.eventId}:ack`);
    }
    if (sessionId) await inSessionOrder(event, sessionId, previous);
    const delivered = await relay(event, installation);
    if (!delivered && sessionId) {
      // Neither delivered nor answered: keep it pending so recovery retries (bounded by its attempts).
      if (!(await activity(installation, sessionId, "error", LINEAR_COPY.unreachable, `${event.eventId}:unreachable`))) return;
    } else if (!delivered) {
      console.warn("[factory-linear] event not delivered", event.kind);
    }
    // Only now is the acknowledged event finished; a crash before this leaves it for recovery.
    await options.outbox.complete(event.organizationId, event.eventId);
  }

  return {
    accept(event, installation) {
      const key = keyOf(event.organizationId, event.eventId);
      if (closed || active.size >= MAX_IN_FLIGHT || active.has(key)) return false;
      const sessionKey = event.payload.sessionId ? JSON.stringify([event.organizationId, event.payload.sessionId]) : null;
      // Taken synchronously, so two events accepted back to back keep their order.
      const previous = sessionKey ? sessionTails.get(sessionKey) : undefined;
      const task: Promise<void> = process(event, installation, previous)
        .catch((error: unknown) => console.warn("[factory-linear] forward failed", error instanceof Error ? error.name : "UnknownError"))
        .finally(() => {
          active.delete(key);
          if (sessionKey && sessionTails.get(sessionKey) === task) sessionTails.delete(sessionKey);
        });
      active.set(key, task);
      if (sessionKey) sessionTails.set(sessionKey, task);
      return true;
    },
    holds: (organizationId, eventId) => active.has(keyOf(organizationId, eventId)),
    hasCapacity: () => !closed && active.size < MAX_IN_FLIGHT,
    async close() {
      closed = true;
      await Promise.allSettled([...active.values()]);
    },
    async idle() {
      while (active.size > 0) await Promise.allSettled([...active.values()]);
    },
  };
}
