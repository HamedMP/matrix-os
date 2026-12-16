/**
 * Spec 652 C3: relay request bodies and the Expo messages built from them.
 *
 * For the same event the relay builds exactly the message the gateway's direct
 * path builds (`packages/gateway/src/channels/push.ts`), so moving a computer
 * to the relay changes nothing a phone sees.
 */
import { z } from 'zod/v4';
import { CanonicalChatIdSchema, MatrixComputerRuntimeSlotSchema, ThreadIdSchema } from '@matrix-os/contracts';
import { MAX_NOTIFICATION_DISMISS_IDS, NotificationDismissDataSchema } from '@matrix-os/contracts/notifications';
import type { ExpoPushMessage } from './expo-client.js';

export const MAX_RELAY_PHONES = 16;
export const MAX_RELAY_DISMISS_EVENTS = 50;
export const MAX_RELAY_BADGE = 9_999;
/** Expo keeps a dismissal for two minutes, as on the direct path. */
const DISMISS_TTL_SECONDS = 120;

// C0 and C1 controls: the gateway strips them from copy, so a body carrying one did not come from it.
const NO_CONTROLS = /^[^\p{Cc}]*$/u;
const PhoneHashSchema = z.string().regex(/^[0-9a-f]{64}$/);
const PhonesSchema = z.array(PhoneHashSchema).min(1).max(MAX_RELAY_PHONES);
const BadgeSchema = z.number().int().min(0).max(MAX_RELAY_BADGE);

export const RelayPushBodySchema = z.strictObject({
  eventId: z.uuid(),
  kind: z.enum(['approval', 'question', 'reply_finished', 'run_failed']),
  title: z.string().max(80).regex(NO_CONTROLS),
  body: z.string().max(180).regex(NO_CONTROLS).optional(),
  target: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('chat'), chatId: CanonicalChatIdSchema }),
    z.strictObject({ type: z.literal('thread'), threadId: ThreadIdSchema }),
  ]),
  /** A chat, thread or event id, or the lowercase SHA-256 hex of a longer one. */
  collapseKey: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
  /** `high` means "deliver as Time Sensitive"; the gateway has already applied the owner's switch. */
  urgency: z.enum(['normal', 'high']),
  badge: BadgeSchema,
  expiresAt: z.iso.datetime(),
  sound: z.boolean(),
  runtimeSlot: MatrixComputerRuntimeSlotSchema.optional(),
  phones: PhonesSchema,
});
export type RelayPushBody = z.infer<typeof RelayPushBodySchema>;

export const RelayDismissBodySchema = z.strictObject({
  eventIds: z.array(z.uuid()).min(1).max(MAX_RELAY_DISMISS_EVENTS),
  badge: BadgeSchema,
  runtimeSlot: MatrixComputerRuntimeSlotSchema.optional(),
  phones: PhonesSchema,
});
export type RelayDismissBody = z.infer<typeof RelayDismissBodySchema>;

/**
 * The relay contract this platform answers with (spec 652 AC-21). Version 2 (C4): `unmatched` holds only listed
 * phones no account holds and none removed in the last 31 days, so the computer may send to them directly. The
 * C3 answer had no `contract`, and its `unmatched` also held phones of other accounts: a computer must not send
 * directly on it.
 */
export const RELAY_CONTRACT = 2;

/** The only success body: how many listed phones the platform reached, and the listed hashes no account holds or recently removed. */
export interface RelayResult {
  contract: typeof RELAY_CONTRACT;
  accepted: number;
  unmatched: string[];
}

/** The direct path's attention push for one device (`sendPush` with an attention payload). */
export function buildRelayPushMessage(body: RelayPushBody, input: { handle: string; token: string; now: Date }): ExpoPushMessage {
  return {
    to: input.token,
    title: body.title,
    ...(body.body === undefined ? {} : { body: body.body }),
    sound: body.sound ? 'default' : null,
    data: {
      v: 1, notificationId: body.eventId, handle: input.handle,
      ...(body.runtimeSlot ? { runtimeSlot: body.runtimeSlot } : {}), target: body.target,
    },
    channelId: body.kind === 'reply_finished' || body.kind === 'run_failed' ? 'replies' : 'attention',
    interruptionLevel: body.urgency === 'high' ? 'time-sensitive' : 'active',
    collapseId: body.collapseKey,
    priority: 'high',
    ttl: Math.max(0, Math.floor((Date.parse(body.expiresAt) - input.now.getTime()) / 1000)),
    badge: body.badge,
  };
}

/**
 * The direct path's dismissal for one device. The phone's schema takes at most
 * 20 ids per message, so a longer list becomes several messages.
 */
export function buildRelayDismissMessages(body: RelayDismissBody, input: { handle: string; token: string }): ExpoPushMessage[] {
  const messages: ExpoPushMessage[] = [];
  for (let index = 0; index < body.eventIds.length; index += MAX_NOTIFICATION_DISMISS_IDS) {
    const data = NotificationDismissDataSchema.parse({
      v: 1, type: 'dismiss', handle: input.handle, runtimeSlot: body.runtimeSlot,
      notificationIds: body.eventIds.slice(index, index + MAX_NOTIFICATION_DISMISS_IDS), badge: body.badge,
    });
    // Expo prefers contentAvailable and still accepts the compatibility alias.
    messages.push({ to: input.token, contentAvailable: true, _contentAvailable: true, priority: 'normal',
      ttl: DISMISS_TTL_SECONDS, data });
  }
  return messages;
}
