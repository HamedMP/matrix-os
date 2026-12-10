import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import { NotificationViewSchema, type NotificationServerFrame, type NotificationTestResult, type NotificationView } from "@matrix-os/contracts";
import type { NotificationPresenceRecord, NotificationPresenceRegistry } from "./presence-registry.js";
import type { NotificationEvent } from "./repository.js";
import { countUnreadNotificationChats, unresolvedNotificationPredicate, watchedNotificationUpdate } from "./event-status.js";
import type { NotificationDatabase } from "./schema.js";
import type { AttentionPush } from "./copy.js";

const MAX_BANNERS = 2;
const ACK_TIMEOUT_MS = 5_000;
type Outcome = "displayed" | "inline" | "unavailable" | "timeout";
const channels = ["electron", "web", "mobile_live"] as const;

export function watchesNotificationChat(record: NotificationPresenceRecord, chatId: string | null) {
  const { attended, visible, focused, viewingChatId } = record.presence;
  return chatId !== null && attended && visible && focused && viewingChatId === chatId;
}
function canBanner(record: NotificationPresenceRecord) {
  const { surface, permission, enabled, presence } = record;
  if (!enabled || !presence.attended) return false;
  if (surface === "electron" || permission === "granted") return permission === "granted";
  return presence.visible && presence.focused;
}

export function createComputerDelivery(options: {
  db: Kysely<NotificationDatabase>; ownerId: string; registry: NotificationPresenceRegistry;
  now(): number; enabled(): boolean; warn(error: unknown): void; wake(): void;
}) {
  const { db, ownerId, registry, now, enabled, warn } = options;
  // One per event, capped even if scheduler concurrency is increased; all paths settle and clear their timer.
  const waiters = new Map<string, { socket: symbol; settle(outcome: Outcome): void }>();
  let closed = false;
  let presenceWork: Promise<void> | undefined;
  let presenceDirty = false;
  const latest = () => registry.list(ownerId);
  function watched(event: NotificationEvent) { return latest().some(record => watchesNotificationChat(record, event.chat_id)); }
  function away() { const records = latest(); return records.length > 0 && records.every(record => !record.presence.attended); }
  function eligibleDevices() {
    return latest().filter(canBanner).sort((a, b) => b.lastActiveAt - a.lastActiveAt || a.deviceId.localeCompare(b.deviceId));
  }
  function fanout(frame: NotificationServerFrame) { if (!closed && enabled()) registry.broadcast(ownerId, frame); }
  function resolve(ids: readonly string[]) {
    for (let offset = 0; offset < ids.length; offset += 50) fanout({ type: "resolve", ids: ids.slice(offset, offset + 50) });
  }
  async function badge() {
    const count = await countUnreadNotificationChats(db, ownerId);
    fanout({ type: "badge", count: Math.min(9_999, count) });
  }
  function onPresence() {
    if (closed || !enabled()) return;
    presenceDirty = true;
    if (presenceWork) return;
    presenceWork = (async () => {
      while (presenceDirty && !closed && enabled()) {
        presenceDirty = false;
        const watchedChats = [...new Set(latest().filter(record => watchesNotificationChat(record, record.presence.viewingChatId))
          .map(record => record.presence.viewingChatId).filter((chatId): chatId is string => chatId !== null))];
        if (watchedChats.length) {
          // Do not settle unevaluated events here: the ladder still has to apply kinds, mute and minimum length.
          const at = now();
          const rows = await db.updateTable("notification_events").set(watchedNotificationUpdate(at))
            .where("owner_id", "=", ownerId).where("chat_id", "in", watchedChats)
            .where("evaluated_at", "is not", null).where("expires_at", ">", new Date(at))
            .where("state", "not in", ["inline", "sending"]).where(unresolvedNotificationPredicate())
            .returning("id").execute();
          resolve(rows.map(row => row.id));
        }
        await badge();
        options.wake();
      }
    })().catch(warn).finally(() => { presenceWork = undefined; });
  }
  registry.setHandlers({
    onPresence(record) { if (record.ownerId === ownerId) onPresence(); },
    onAck(connection, frame) {
      const waiter = waiters.get(frame.id);
      if (enabled() && connection.ownerId === ownerId && waiter?.socket === connection.connectionId) waiter.settle(frame.outcome);
    },
    onClicked(connection, frame) {
      if (closed || !enabled() || connection.ownerId !== ownerId) return;
      // A current authenticated socket can only open an event reserved for its device.
      void db.updateTable("notification_events").set({ state: "resolved", resolved_at: new Date(now()), claim_token: null, phone_send_after: null })
        .where("owner_id", "=", ownerId).where("id", "=", frame.id).where(unresolvedNotificationPredicate())
        .where("expires_at", ">", new Date(now()))
        .where(sql<boolean>`EXISTS (SELECT 1 FROM notification_attempts attempt WHERE attempt.event_id=notification_events.id
          AND attempt.device_id=${connection.deviceId} AND attempt.channel IN ('electron','web','mobile_live'))`)
        .returning("id").executeTakeFirst().then(row => { if (row) resolve([row.id]); }).catch(warn);
    },
  });
  function sendAndWait(presence: NotificationPresenceRecord, id: string, frame: NotificationServerFrame): Promise<Outcome> {
    if (closed || !enabled() || waiters.size >= 64) return Promise.resolve("unavailable");
    return new Promise(resolveWaiter => {
      const settle = (outcome: Outcome) => {
        clearTimeout(timer);
        waiters.delete(id);
        resolveWaiter(outcome);
      };
      const timer = setTimeout(() => settle("timeout"), ACK_TIMEOUT_MS);
      waiters.set(id, { socket: presence.connectionId, settle });
      if (!registry.send(ownerId, presence.connectionId, frame)) settle("unavailable");
    });
  }
  function lockBannerClaim(trx: Transaction<NotificationDatabase>, event: NotificationEvent) {
    return trx.selectFrom("notification_events").select("id").where("id", "=", event.id)
      .where("owner_id", "=", ownerId).where("state", "=", "sending").where("claim_token", "=", event.claim_token)
      .where("expires_at", ">", new Date(now())).forUpdate().executeTakeFirst();
  }
  async function banner(event: NotificationEvent & { previouslyPushed: boolean }, copy: AttentionPush): Promise<{ outcome: "inline" | "displayed"; deviceId: string; at: number } | null> {
    const history = await db.selectFrom("notification_attempts").select(["device_id", "outcome", "created_at"])
      .where("event_id", "=", event.id).where("channel", "in", channels).limit(MAX_BANNERS).execute();
    const previous = history.find(row => row.outcome === "displayed" || row.outcome === "inline");
    if (previous) {
      if (event.delivered_device || !previous.device_id || event.previouslyPushed) return null;
      return { outcome: previous.outcome === "inline" ? "inline" : "displayed", deviceId: previous.device_id,
        at: new Date(previous.created_at).getTime() };
    }
    if (history.length >= MAX_BANNERS) return null;
    // Agent items (spec 2782 INB-9) get no banner frame. Web and Electron render them as agent
    // toasts from /ws/agents/stream, and the banner view is strict (chat or thread targets):
    // a released client would reject an agent item, so sending one needs a surface that says
    // it can show it, which no hello frame carries yet. The phone push is unaffected.
    if (copy.target.type === "agent_item") return null;
    const notification = NotificationViewSchema.parse({ id: copy.id, kind: copy.kind, title: copy.title,
      body: copy.body, urgency: event.urgency, target: copy.target, expiresAt: copy.expiresAt });
    let attempted = history.length;
    for (const candidate of eligibleDevices()) {
      if (attempted >= MAX_BANNERS || closed || !enabled()) break;
      if (history.some(row => row.device_id === candidate.deviceId)) continue;
      if (watched(event)) return { outcome: "inline", deviceId: candidate.deviceId, at: now() };
      const attemptId = randomUUID();
      const reserved = await db.transaction().execute(async trx => {
        if (!await lockBannerClaim(trx, event) || closed || !enabled()) return false;
        await trx.insertInto("notification_attempts").values({ id: attemptId, event_id: event.id,
          channel: candidate.surface === "mobile" ? "mobile_live" : candidate.surface, device_id: candidate.deviceId,
          // A crash between this commit and the ACK spends the attempt without re-showing that device.
          outcome: "timeout", created_at: new Date(now()) }).execute();
        return true;
      });
      if (!reserved) return null;
      attempted++;
      const delivery = await db.transaction().execute(async trx => {
        // Resolution writes take the same row lock. Queue the frame before releasing it,
        // and await the device acknowledgement only after the transaction ends.
        if (!await lockBannerClaim(trx, event) || closed || !enabled() || new Date(event.expires_at).getTime() <= now()) return null;
        if (watched(event)) return { outcome: "inline" as const };
        const current = latest().find(record => record.connectionId === candidate.connectionId);
        return { outcome: current && canBanner(current) ? sendAndWait(current, notification.id, { type: "show", notification }) : "unavailable" as const };
      });
      if (!delivery) return null;
      const outcome = await delivery.outcome;
      if (closed) return null;
      const at = now();
      if (outcome !== "timeout") await db.updateTable("notification_attempts").set({ outcome, created_at: new Date(at) })
        .where("id", "=", attemptId).execute();
      if (outcome === "inline" || outcome === "displayed") return { outcome, deviceId: candidate.deviceId, at };
    }
    return null;
  }
  async function testBanner(deviceId: string): Promise<NotificationTestResult> {
    const candidate = latest().find(record => record.deviceId === deviceId && record.surface !== "mobile" && canBanner(record));
    if (!candidate || candidate.surface === "mobile") return { delivered: false, channel: null };
    const id = randomUUID();
    const outcome = await sendAndWait(candidate, id, { type: "test", id });
    return outcome === "displayed" ? { delivered: true, channel: candidate.surface } : { delivered: false, channel: null };
  }
  return { watched, away, eligibleDevices, banner, resolve, badge, onPresence, testBanner,
    close() {
      closed = true;
      registry.setHandlers({});
      for (const waiter of waiters.values()) waiter.settle("unavailable");
      return presenceWork;
    },
  };
}
