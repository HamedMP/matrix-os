import type { Kysely } from "kysely";
import type { AgentThreadEvent, NotificationPreferences } from "@matrix-os/contracts";
import type { ChatOutboxSink } from "../chat/outbox-delivery.js";
import type { ChatOutboxEventType } from "../chat/records.js";
import type { CodingAgentThreadStore } from "../coding-agents/thread-store.js";
import type { NotificationDatabase } from "./schema.js";
import { createAttentionRequestSource } from "./request-source.js";
import { createNotificationRepository, type NotificationEvent } from "./repository.js";
import { attentionPush, NotificationDeferredError, NotificationPermanentError, type NotificationTransport } from "./copy.js";
import { resolveChatNotifications } from "./chat-resolution.js";
import { createCanonicalRunSource, isTerminalNotification, runDeliveryTime } from "./run-source.js";
import { createThreadNotificationSource } from "./thread-source.js";
import { createGuardianTipSource } from "./guardian-source.js";
import { createNotificationDismissalWorker } from "./dismissal-worker.js";
import { createNotificationEventStatus } from "./event-status.js";
import { createComputerDelivery } from "./computer-delivery.js";
import type { NotificationPresenceRegistry } from "./presence-registry.js";

export interface NotificationRouterOptions {
  db: Kysely<NotificationDatabase>; ownerId: string;
  preferences(): Promise<NotificationPreferences>; transport: NotificationTransport;
  threads?: CodingAgentThreadStore; presence?: NotificationPresenceRegistry;
  now?: () => number; enabled?: () => boolean; logger?: Pick<Console, "warn">;
}
export function createNotificationRouter(options: NotificationRouterOptions) {
  const source = createAttentionRequestSource(options.db, options.ownerId);
  const runSource = createCanonicalRunSource(options.db, options.ownerId);
  const guardianTipSource = createGuardianTipSource(options.db, options.ownerId);
  const repository = createNotificationRepository(options.db, options.ownerId);
  const eventStatus = createNotificationEventStatus(options.db, options.ownerId);
  const threadSource = options.threads && createThreadNotificationSource(options.db, options.threads, options.ownerId);
  const now = options.now ?? Date.now;
  const startedAt = now();
  const enabled = () => !closed && (options.enabled?.() ?? true);
  type ChatWork = { chatId: string; eventType: ChatOutboxEventType; refs?: string[]; runId?: string; interactionId?: string; resolve: boolean };
  type Work = ChatWork | { threadId: string; refs: string[] };
  const queue: Work[] = []; // Source references only; capped at 1,000 and removed by the single worker.
  const spills = new Set<Promise<void>>(); // At most four direct overflow writes; removed when settled and drained on close.
  let closed = false, storageOpen = true, closing: Promise<void> | undefined;
  let worker: Promise<void> | undefined, ticking: Promise<void> | undefined, reconciling: Promise<void> | undefined;
  let overflow = false, started = false, tickRequested = false;
  let droppedTerminalEvents = 0, nextDropReportAt = 0;
  let deliveredCursor: string | undefined;
  const timers: ReturnType<typeof setInterval>[] = []; // Exactly three, cleared on close.
  const warn = (error: unknown) => (options.logger ?? console).warn(`[notifications] Delivery unavailable: ${error instanceof Error ? error.name : "UnknownError"}`);
  const computer = options.presence && createComputerDelivery({ db: options.db, ownerId: options.ownerId,
    registry: options.presence, now, enabled, warn, wake: wakeTick });

  function wakeTick() {
    if (!started || !enabled()) return;
    if (ticking) { tickRequested = true; return; }
    void tick().catch(warn);
  }
  function resolved(rows: Array<{ id: string }>) { computer?.resolve(rows.map(row => row.id)); }
  const dismiss = options.transport.dismiss && createNotificationDismissalWorker({
    db: options.db, ownerId: options.ownerId, now, send: options.transport.dismiss, warn,
  });

  function reportTerminalDrops() {
    if (!droppedTerminalEvents || now() < nextDropReportAt) return;
    (options.logger ?? console).warn("[notifications] Terminal events dropped while queue is full", { dropped: droppedTerminalEvents });
    droppedTerminalEvents = 0;
    nextDropReportAt = now() + 60_000;
  }

  async function ingestChat(work?: ChatWork) {
    if (work) {
      if (work.resolve) resolved(await resolveChatNotifications(options.db, options.ownerId, work.chatId, now(), work.interactionId));
      if (work.eventType === "run.completed" || work.eventType === "run.failed") {
        if (!work.runId) return;
        const kind = work.eventType === "run.completed" ? "reply_finished" : "run_failed";
        const run = await runSource(work.chatId, work.runId, kind);
        if (!run || closed) return;
        // The first claim evaluates policy and schedules the actual deadline. A settings read cannot lose the committed alert.
        await repository.insert(run, run.createdAt.getTime());
        resolved(await resolveChatNotifications(options.db, options.ownerId, work.chatId, now()));
        return;
      }
      if (work.eventType !== "interaction.requested" && (work.eventType !== "run.activity" || !work.refs?.length)) return;
    }
    for (const request of await source.list(now(), { ...work, missingOnly: true })) {
      if (closed) return;
      await repository.insert(request);
    }
  }
  async function recoverThreads() {
    let inserted = 0;
    for await (const request of threadSource?.recover(now()) ?? []) {
      if (!enabled()) return;
      if (await repository.insert(request) && ++inserted >= 50) return;
    }
  }
  async function ingest(work?: Work) {
    if (work && "threadId" in work) {
      if (!threadSource) return;
      // Capture exact candidates before reading thread state. A newer event
      // recovered during this read has no evidence in this snapshot.
      const candidates = await repository.readThreadResolutionCandidates(work.threadId, now());
      const { active, newEvents, resolveAll } = await threadSource.committed(work.threadId, work.refs, now());
      const activeRefs = new Set(active.map(event => event.ref)); // At most the thread store's 500 retained events.
      const resolved = candidates.filter(event => resolveAll
        || (!isTerminalNotification(event.kind) && !activeRefs.has(event.source_ref)));
      const settled = await repository.resolveThread(work.threadId, resolved.map(event => event.id), now());
      computer?.resolve(settled.map(row => row.id));
      for (const event of newEvents) {
        if (!enabled()) return;
        const dueAt = isTerminalNotification(event.kind) ? event.createdAt.getTime() : undefined;
        await repository.insert(event, dueAt);
      }
      return;
    }
    await ingestChat(work);
    if (!work && enabled()) await recoverThreads();
  }
  function flush(): Promise<void> {
    if (worker) return worker;
    worker = (async () => {
      while (queue.length && !closed) await ingest(queue.shift());
      if (overflow && !closed) { overflow = false; await ingest(); }
    })().finally(() => {
      worker = undefined;
      reportTerminalDrops();
      if (queue.length && !closed) void flush().catch(warn);
      if (computer && !closed) { wakeTick(); void computer.badge().catch(warn); }
    });
    return worker;
  }
  const onChatEvent: ChatOutboxSink = ({ owner, event }) => {
    if (!enabled() || owner.type !== "personal" || owner.ownerId !== options.ownerId
      || !["run.activity", "chat.user_state_updated", "chat.updated", "chat.deleted",
        "interaction.requested", "interaction.resolved", "run.completed", "run.failed", "run.aborted"].includes(event.eventType)) return;
    // The real outbox strips activityIds and publishes committed activities in streamContent.
    const content = event.payload.streamContent;
    const activities = content && typeof content === "object" && "activities" in content && Array.isArray(content.activities)
      ? content.activities : undefined;
    const refs = activities?.slice(0, 100).flatMap((activity: unknown) => {
      if (!activity || typeof activity !== "object" || !("type" in activity) || !("id" in activity)
        || !["approval.requested", "input.requested"].includes(String(activity.type)) || typeof activity.id !== "string" || activity.id.length > 160) return [];
      return [activity.id];
    });
    const resolvesRequest = activities?.some((activity: unknown) =>
      activity && typeof activity === "object" && "type" in activity
      && ["approval.resolved", "input.resolved"].includes(String(activity.type)));
    if (event.eventType === "run.activity" && !refs?.length && !resolvesRequest) return;
    const { runId, interactionId } = event.payload;
    const resolve = event.eventType === "run.activity" ? !!resolvesRequest : event.eventType !== "interaction.requested";
    enqueue({ chatId: event.chatId, eventType: event.eventType, resolve, ...(refs?.length ? { refs } : {}),
      ...(typeof runId === "string" && runId.length <= 160 ? { runId } : {}),
      ...(event.eventType === "interaction.resolved" && typeof interactionId === "string" && interactionId.length <= 160 ? { interactionId } : {}) },
    event.eventType === "run.completed" || event.eventType === "run.failed");
  };
  function enqueue(work: Work, terminalOnly: boolean) {
    if (queue.length < 1000) queue.push(work);
    else if (terminalOnly) {
      droppedTerminalEvents = Math.min(droppedTerminalEvents + 1, Number.MAX_SAFE_INTEGER);
      overflow = true;
      return;
    }
    else if (spills.size < 4) {
      const spill = ingest(work).catch(warn).finally(() => { spills.delete(spill); });
      spills.add(spill);
    } else overflow = true; // Durable source journal covers bursts beyond the four overflow writes, with no unbounded waiters.
    void flush().catch(warn);
  }
  const threadSubscription = options.threads?.registerEventSink(({ ownerId, threadId, events }) => {
    if (!enabled() || ownerId !== options.ownerId) return;
    const relevant = events.filter(event => ["approval.requested", "approval.resolved", "user_input.requested", "user_input.answered",
      "thread.completed", "thread.error", "turn.accepted"].includes(event.type)
      || (event.type === "thread.status" && ["archived", "aborted", "failed", "completed"].includes(event.status)));
    if (!relevant.length) return;
    enqueue({ threadId, refs: relevant.slice(0, 100).map(event => event.eventId) },
      relevant.every(event => event.type === "thread.completed" || event.type === "thread.error"));
  });
  async function reserveLegacyThreadPush(ownerId: string, event: AgentThreadEvent): Promise<boolean> {
    if (!threadSource || ownerId !== options.ownerId) return true;
    if (event.type !== "approval.requested" && event.type !== "user_input.requested") return true;
    const request = await threadSource.legacyRequest(event, now());
    // Reserve the same request identity that the router will recover after re-enable.
    return !!request && await repository.insert(request, undefined, "suppressed");
  }
  async function pendingNotification(event: NotificationEvent, showPreview: boolean) {
    if (event.source === "coding_agent") return threadSource?.pending(event, now(), showPreview);
    if (event.kind === "guardian_tip") return guardianTipSource(event);
    if (isTerminalNotification(event.kind) && event.chat_id && event.run_id) {
      return runSource(event.chat_id, event.run_id, event.kind, showPreview);
    }
    return source.pending(event, now());
  }

  async function recoverDelivered() {
    // The durable source can settle while no committed-event listener is running.
    // Scan a bounded page and rotate the keyset once per reconciliation pass.
    const page = await eventStatus.listDelivered(now(), deliveredCursor);
    deliveredCursor = page.nextId;
    for (let offset = 0; offset < page.rows.length && enabled(); offset += 4) {
      await Promise.all(page.rows.slice(offset, offset + 4).map(async event => {
        if (event.source === "coding_agent" && !threadSource) return;
        try {
          const pending = await pendingNotification(event, false);
          if (enabled() && (!pending || ("read" in pending && pending.read)) && await eventStatus.opened(event.id, now())) {
            computer?.resolve([event.id]);
          }
        } catch (error: unknown) {
          warn(error);
        }
      }));
    }
  }

  async function deliver(event: Awaited<ReturnType<typeof repository.claim>>[number]) {
    if (!enabled()) return;
    try {
      const { kind } = event;
      const preferences = await options.preferences().catch((error: unknown) => {
        if (!isTerminalNotification(kind)) throw error;
        warn(error);
        throw new NotificationDeferredError(now() + 30_000);
      });
      // Guardian tips have no event toggle of their own: their mute lives in the Guardian settings.
      const enabledKind = kind === "guardian_tip" ? true : kind === "reply_finished" ? preferences.events.replyFinished
        : kind === "run_failed" ? preferences.events.runFailed : preferences.events[kind];
      if (!enabledKind || (!computer && preferences.phone.mode === "never")) {
        await repository.finish(event, "suppressed", now()); return;
      }
      const terminal = isTerminalNotification(kind);
      const pending = await pendingNotification(event, preferences.content.showPreview);
      if (!pending) { await repository.finish(event, "resolved", now()); return; }
      if (kind === "guardian_tip" && "muted" in pending) {
        if (pending.read || pending.muted) { await repository.finish(event, pending.read ? "resolved" : "suppressed", now()); return; }
      }
      // A tip is informational like a finished reply: an attended computer gets it first, the phone after the reply delay.
      const replyTimed = terminal || kind === "guardian_tip";
      if (terminal) {
        const durationMs = "durationMs" in pending ? pending.durationMs : undefined;
        const minimumMs = preferences.events.minReplySeconds * 1000;
        if (("muted" in pending && pending.muted)
          || (pending.kind === "reply_finished" && minimumMs > 0 && (durationMs === undefined || durationMs < minimumMs))) {
          await repository.finish(event, "suppressed", now()); return;
        }
      }
      if (computer?.watched(event)) {
        if (await repository.finishWatched(event, now())) computer.resolve([event.id]);
        return;
      }
      if (terminal && "read" in pending && pending.read) { await repository.finish(event, "resolved", now()); return; }
      // A submitted answer may still fail delivery and reopen this same request.
      if ("answerInFlight" in pending && pending.answerInFlight) { await repository.defer(event, now() + 2000); return; }
      if (!enabled() || !await repository.stillClaimed(event)) return;
      const canSend = async () => enabled() && await repository.stillClaimed(event);
      const copy = attentionPush(event, pending, preferences);
      const push = () => options.transport.send(copy, canSend);
      const mode = preferences.phone.mode;
      if (computer && mode === "always" && !event.previouslyPushed) {
        // Fan-out is opt-in. Hold the claim until the two independent deliveries settle.
        const [phone, banner] = await Promise.allSettled([push(), computer.banner(event, copy)]);
        if (banner.status === "rejected") warn(banner.reason);
        if (!storageOpen) return;
        if (phone.status === "rejected") throw phone.reason;
        if (phone.value === false) await repository.defer(event, now() + 2000);
        else await repository.finish(event, "pushed", now());
        return;
      }
      const banner = computer && await computer.banner(event, copy);
      if (!storageOpen) return;
      if (banner?.outcome === "inline" || computer?.watched(event)) {
        if (await repository.finishWatched(event, now())) computer?.resolve([event.id]);
        return;
      }
      if (event.previouslyPushed) {
        await repository.finishComputer(event, "pushed", null, banner?.deviceId);
        return;
      }
      if (banner?.outcome === "displayed") {
        const displayedAt = banner.at;
        const escalation = mode === "never" || replyTimed ? null
          : displayedAt + Math.min(120_000, Math.floor((new Date(event.expires_at).getTime() - displayedAt) / 2));
        // Older gateways claim only open rows with a deadline. The displayed
        // attempt and delivered_device retain the banner without spending it twice.
        await repository.finishComputer(event, "open", escalation, banner.deviceId);
        return;
      }
      if (mode === "never") { await repository.finishComputer(event, "open", null); return; }
      const originalDue = event.phone_send_after?.getTime() ?? now();
      const waitUntil = replyTimed ? Math.max(runDeliveryTime(pending.createdAt, preferences), computer ? startedAt + 30_000 : 0,
        event.firstEvaluation || !computer ? 0 : originalDue)
        : (mode === "always" || computer?.away() && !event.delivered_device && event.push_attempts === 0 ? now() : originalDue);
      if (waitUntil > now()) { await repository.defer(event, waitUntil); return; }
      const dispatched = await push();
      if (!storageOpen) return;
      if (dispatched === false) await repository.defer(event, now() + 2000);
      else await repository.finish(event, "pushed", now());
    } catch (error: unknown) {
      if (storageOpen && error instanceof NotificationDeferredError) { await repository.defer(event, error.retryAt); return; }
      warn(error);
      // A refused relay request fails the event now: no retry and no direct send.
      if (storageOpen && error instanceof NotificationPermanentError) { await repository.finish(event, "failed", now()); return; }
      if (storageOpen) await repository.retry(event, now());
    }
  }
  function tick(): Promise<void> {
    reportTerminalDrops();
    if (ticking) return ticking;
    if (!enabled()) return Promise.resolve();
    ticking = (async () => {
      resolved(await repository.expire(now()));
      const due = await repository.claim(now(), computer && {
        devices: computer.eligibleDevices().map(record => record.deviceId), away: computer.away(),
      });
      for (let offset = 0; offset < due.length && !closed; offset += 4) await Promise.all(due.slice(offset, offset + 4).map(deliver));
      if (!closed && dismiss) await dismiss();
    })().finally(() => {
      ticking = undefined;
      if (tickRequested) { tickRequested = false; wakeTick(); }
    });
    return ticking;
  }
  function reconcile(): Promise<void> {
    if (reconciling) return reconciling;
    if (!enabled()) return Promise.resolve();
    reconciling = (async () => {
      await ingest();
      if (enabled()) await recoverDelivered();
    })().finally(() => { reconciling = undefined; });
    return reconciling;
  }
  return { onChatEvent, reserveLegacyThreadPush, flush, tick, reconcile,
    testBanner: (deviceId: string) => computer?.testBanner(deviceId) ?? Promise.resolve({ delivered: false, channel: null } as const),
    onOpened(id: string) { computer?.resolve([id]); },
    start() {
      if (closed || timers.length) return;
      started = true;
      void reconcile().catch(warn);
      for (const [work, interval] of [[tick, 2000], [reconcile, 30_000], [() => repository.sweep(now()), 3_600_000]] as const) {
        const timer = setInterval(() => { void work().catch(warn); }, interval); timer.unref?.(); timers.push(timer);
      }
    },
    close(): Promise<void> {
      if (closing) return closing;
      threadSubscription?.dispose();
      closed = true;
      const computerClosed = computer?.close();
      for (const timer of timers.splice(0)) clearInterval(timer); queue.length = 0;
      closing = (async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try { await Promise.race([Promise.allSettled([worker, ticking, reconciling, computerClosed, ...spills]), new Promise<void>(resolve => { timer = setTimeout(resolve, 2000); })]); }
        finally { storageOpen = false; if (timer) clearTimeout(timer); }
      })();
      return closing;
    },
  };
}
