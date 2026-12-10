/**
 * Spec 652 C4: phone pushes and dismissals through the platform relay.
 *
 * Each call lists the phones whose switch is on for this computer and that were seen in the
 * last 30 days, as SHA-256 hashes of their push identity. Until C5 the direct Expo path stays
 * as the fallback: after a 2xx only `unmatched` phones get a direct send; after 5xx, timeout or
 * network failure (with retries) every listed phone does. A 429 sends nothing directly and is
 * deferred; any other 4xx is permanent.
 */
import type { Kysely } from "kysely";
import { NotificationBadgeSchema } from "@matrix-os/contracts";
import type { PushAdapter, PushPhone } from "../channels/push.js";
import {
  AttentionPushSchema, attentionCollapseKey, NotificationDeferredError, NotificationPermanentError, type NotificationTransport,
} from "./copy.js";
import { createPushDeliveryReceipts, type PushDeliveryReceipts } from "./delivery-receipts.js";
import { createExpoNotificationTransport, createNotificationBadgeReader } from "./expo-transport.js";
import {
  createPlatformRelayClient, MAX_RELAY_PHONES, type NotificationTransportSelection, type PlatformRelayClient, type RelayOutcome,
} from "./relay-client.js";
import type { NotificationDatabase } from "./schema.js";

const MAX_RELAY_BADGE = 9_999;

type Refusal = Extract<RelayOutcome, { type: "rate_limited" | "rejected" | "unreadable" }>;

function refused(outcome: Refusal): never {
  // A rate limit waits without spending a router attempt, like the direct path's local window.
  if (outcome.type === "rate_limited") throw new NotificationDeferredError(outcome.retryAt);
  if (outcome.type === "rejected") throw new NotificationPermanentError();
  // The platform may already have sent: retry the relay later rather than send directly now.
  throw new Error("Push relay unavailable");
}

export function createRelayNotificationTransport(options: {
  ownerId: string;
  push: PushAdapter;
  receipts: PushDeliveryReceipts;
  relay: PlatformRelayClient;
  badge(): Promise<number>;
  runtimeSlot?: string;
  now?: () => number;
}): NotificationTransport {
  const { ownerId, push, receipts, relay } = options;
  const now = options.now ?? Date.now;
  const slot = options.runtimeSlot ? { runtimeSlot: options.runtimeSlot } : {};
  const relayBadge = (badge: number) => Math.min(NotificationBadgeSchema.parse(badge), MAX_RELAY_BADGE);

  return {
    async send(input, canSend) {
      const notification = AttentionPushSchema.parse(input);
      if (notification.ownerId !== ownerId) throw new Error("Push owner unavailable");
      const expired = () => Date.parse(notification.expiresAt) <= now();
      if (expired()) return false;
      const delivered = new Set(await receipts.delivered(notification.id, ownerId));
      const listed = (await push.listPhones(ownerId, MAX_RELAY_PHONES)).filter(phone => !delivered.has(phone.delivery));
      if (!listed.length) return;
      if (!await canSend() || expired()) return false;
      const badge = await options.badge();
      const outcome = await relay.push({
        eventId: notification.id, kind: notification.kind, title: notification.title, body: notification.body,
        target: notification.target, collapseKey: attentionCollapseKey(notification),
        urgency: notification.timeSensitive ? "high" : "normal", badge: relayBadge(badge), expiresAt: notification.expiresAt,
        phones: listed.map(phone => phone.phone), sound: notification.sound, ...slot,
      });
      const direct = async (phones: readonly PushPhone[]) => phones.length
        ? push.sendAttentionToPhones(notification, badge, canSend, new Set(phones.map(phone => phone.phone))) : undefined;
      if (outcome.type === "unavailable") return direct(listed);
      if (outcome.type !== "accepted") return refused(outcome);
      const unmatched = new Set(outcome.unmatched);
      // Relayed phones get receipts first, so a retry of this event never lists or sends to them again.
      await receipts.remember(notification.id, ownerId,
        listed.filter(phone => !unmatched.has(phone.phone)).map(phone => phone.delivery));
      return direct(listed.filter(phone => unmatched.has(phone.phone)));
    },

    async dismiss(deliveries) {
      const phones = (await push.listPhones(ownerId, MAX_RELAY_PHONES))
        .filter(phone => deliveries.some(delivery => delivery.tokenHash === phone.delivery));
      if (!phones.length) return [];
      const reached = new Set(phones.map(phone => phone.delivery));
      const eventIds = [...new Set(deliveries.filter(delivery => reached.has(delivery.tokenHash)).map(delivery => delivery.notificationId))];
      const badge = await options.badge();
      const outcome = await relay.dismiss({ eventIds, phones: phones.map(phone => phone.phone), badge: relayBadge(badge), ...slot });
      const direct = async (targets: readonly PushPhone[]) => {
        const keep = new Set(targets.map(target => target.delivery));
        const subset = deliveries.filter(delivery => keep.has(delivery.tokenHash));
        return subset.length ? push.sendDismiss(ownerId, subset, badge) : [];
      };
      if (outcome.type === "unavailable") return direct(phones);
      if (outcome.type !== "accepted") return refused(outcome);
      const unmatched = new Set(outcome.unmatched);
      return direct(phones.filter(phone => unmatched.has(phone.phone)));
    },
  };
}

/** The phone transport this computer was started with: direct Expo by default, the platform relay when selected. */
export function createNotificationTransport(options: {
  selection: NotificationTransportSelection;
  db: Kysely<NotificationDatabase>;
  ownerId: string;
  push: PushAdapter;
}): NotificationTransport {
  const { selection, db, ownerId, push } = options;
  if (selection.kind === "direct") return createExpoNotificationTransport({ db, ownerId, push });
  return createRelayNotificationTransport({
    ownerId, push, receipts: createPushDeliveryReceipts(db), badge: createNotificationBadgeReader(db, ownerId),
    runtimeSlot: selection.runtimeSlot,
    relay: createPlatformRelayClient({ platformUrl: selection.platformUrl, handle: selection.handle, token: selection.token }),
  });
}
