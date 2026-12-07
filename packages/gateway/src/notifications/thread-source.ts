import type { AgentThreadEvent } from "@matrix-os/contracts";
import type { Kysely } from "kysely";
import type { ChatDatabase } from "../chat/database.js";
import type { ThreadNotificationHistory } from "../coding-agents/thread-notification-history.js";
import type { CodingAgentThreadStore } from "../coding-agents/thread-store.js";
import { isCanonicalNotificationThread, resolveLegacyThreadOwner } from "./canonical-thread.js";
import { canonicalAttentionKey, type AttentionRequest } from "./request-source.js";
import type { NotificationEventKind } from "./events-schema.js";
import type { NotificationEvent } from "./repository.js";
import { isTerminalNotification } from "./run-source.js";
import type { NotificationDatabase } from "./schema.js";

type ThreadRequestEvent = Extract<AgentThreadEvent, { type: "approval.requested" | "user_input.requested" }>;
export interface ThreadNotification {
  ref: string;
  source: "coding_agent";
  kind: NotificationEventKind;
  threadId: string;
  chatId: null;
  runId: null;
  dedupeKey: string;
  createdAt: Date;
  expiresAt: Date;
  durationMs?: number;
  preview?: string;
}

function candidate(event: AgentThreadEvent, kind: NotificationEventKind, expiresAt?: string,
  details: Pick<ThreadNotification, "durationMs" | "preview"> = {}): ThreadNotification {
  const createdAt = new Date(event.occurredAt);
  return {
    ref: event.eventId, source: "coding_agent", kind, threadId: event.threadId, chatId: null, runId: null,
    dedupeKey: `thread:${event.threadId}:${kind}:${event.eventId}`, createdAt,
    expiresAt: new Date(expiresAt ?? createdAt.getTime() + 24 * 60 * 60_000),
    ...details,
  };
}

function threadRequest(event: ThreadRequestEvent): ThreadNotification {
  if (event.type === "approval.requested") return candidate(event, "approval", event.approval.expiresAt);
  const expiresAt = event.request.expiresAt ?? (event.request.autoResolutionMs
    ? new Date(Date.parse(event.occurredAt) + event.request.autoResolutionMs).toISOString() : undefined);
  return candidate(event, "question", expiresAt, { preview: event.request.title });
}

function turnBoundary(event: AgentThreadEvent): boolean {
  return event.type === "turn.accepted" || event.type === "thread.created";
}

function terminalKind(event: AgentThreadEvent): "reply_finished" | "run_failed" | undefined {
  if (event.type === "thread.error") return "run_failed";
  if (event.type !== "thread.completed" || event.outcome === "aborted") return;
  return event.outcome === "failed" ? "run_failed" : "reply_finished";
}

function pendingRequests(history: ThreadNotificationHistory, now: number): ThreadNotification[] {
  // One entry per retained thread request (each thread has at most 500 retained events).
  const pending = new Map<string, ThreadRequestEvent>();
  for (const event of history.events) {
    if (turnBoundary(event) || event.type === "thread.completed" || event.type === "thread.error"
      || (event.type === "thread.status" && ["archived", "aborted", "failed", "completed"].includes(event.status))) {
      pending.clear();
    } else if (event.type === "approval.requested") {
      const key = `approval:${event.approval.approvalId}`;
      if (!pending.has(key)) pending.set(key, event);
    } else if (event.type === "user_input.requested") {
      const key = `question:${event.request.requestId}`;
      if (!pending.has(key)) pending.set(key, event);
    } else if (event.type === "approval.resolved") {
      pending.delete(`approval:${event.approvalId}`);
    } else if (event.type === "user_input.answered") {
      pending.delete(`question:${event.requestId}`);
    }
  }
  return [...pending.values()].map(threadRequest).filter(request => request.expiresAt.getTime() > now);
}

function committedReplyPreview(events: AgentThreadEvent[]): string | undefined {
  const last = events.findLast(event => event.type === "assistant.text.completed");
  if (!last) return;
  let preview = "";
  for (const event of events) {
    if (event === last || preview.length >= 180) break;
    if (event.type === "assistant.text.delta" && event.messageId === last.messageId) preview += event.delta.slice(0, 180 - preview.length);
  }
  return preview;
}

function terminalNotifications(history: ThreadNotificationHistory, refs: readonly string[], previews: boolean): ThreadNotification[] {
  const terminal: ThreadNotification[] = [];
  let start = 0;
  let settled = false;
  for (const [index, event] of history.events.entries()) {
    if (turnBoundary(event)) {
      start = index;
      settled = false;
    }
    if (event.type === "thread.completed" && event.outcome === "aborted") settled = true;
    const kind = terminalKind(event);
    if (!kind || settled) continue;
    settled = true;
    if (!refs.includes(event.eventId)) continue;
    const turnStart = history.events[start];
    const finishedAt = Date.parse(event.occurredAt);
    const startedAt = turnStart && turnBoundary(turnStart) ? Date.parse(turnStart.occurredAt)
      : history.turnStarts.findLast(acceptedAt => acceptedAt <= finishedAt) ?? history.initialStartedAt;
    terminal.push(candidate(event, kind, undefined, {
      durationMs: startedAt === undefined ? undefined : finishedAt - startedAt,
      ...(previews && kind === "reply_finished" ? { preview: committedReplyPreview(history.events.slice(start, index)) } : {}),
    }));
  }
  return terminal;
}

export function createThreadNotificationSource(db: Kysely<NotificationDatabase>, threads: CodingAgentThreadStore, ownerId: string) {
  const principal = { userId: ownerId, source: "configured-container" as const };
  const chatDb = db as unknown as Kysely<ChatDatabase>;
  async function cutoff() {
    const migration = await db.selectFrom("notification_schema_migrations").select("applied_at")
      .where("version", "=", 6).executeTakeFirstOrThrow();
    return new Date(migration.applied_at).getTime();
  }
  async function eligible(history: ThreadNotificationHistory) {
    return !await isCanonicalNotificationThread(chatDb, ownerId, history.threadId, history.requestId);
  }
  async function historyFor(threadId: string) {
    return (await threads.notificationHistory(principal, { threadId }))[0];
  }
  return {
    async committed(threadId: string, refs: string[], now: number) {
      const history = await historyFor(threadId);
      if (!history || !await eligible(history)) return { active: [], newEvents: [], resolveAll: true };
      const since = await cutoff();
      const active = pendingRequests(history, now);
      const newEvents = [...active.filter(request => refs.includes(request.ref)), ...terminalNotifications(history, refs, false)]
        .filter(event => event.createdAt.getTime() >= since && event.expiresAt.getTime() > now);
      return { active, newEvents, resolveAll: false };
    },
    async pending(event: NotificationEvent, now: number, previews: boolean) {
      if (!event.thread_id) return;
      const history = await historyFor(event.thread_id);
      if (!history || !await eligible(history)) return;
      const records = isTerminalNotification(event.kind) ? terminalNotifications(history, [event.source_ref], previews) : pendingRequests(history, now);
      return records.find(record => record.dedupeKey === event.dedupe_key);
    },
    async *recover(now: number) {
      const since = await cutoff();
      const records = await threads.notificationHistory(principal, { attentionAfter: since });
      for (const history of records) {
        const pending = pendingRequests(history, now).filter(request => request.createdAt.getTime() >= since);
        if (pending.length && await eligible(history)) yield* pending;
      }
    },
    async legacyRequest(event: ThreadRequestEvent, now: number): Promise<ThreadNotification | AttentionRequest | undefined> {
      const history = await historyFor(event.threadId);
      if (!history) return;
      const request = pendingRequests(history, now).find(request => request.ref === event.eventId);
      if (!request) return;
      const binding = await resolveLegacyThreadOwner(chatDb, ownerId, event.threadId, history.requestId);
      if (binding.type === "standalone") return request;
      if (binding.type !== "canonical") return;
      const kind = event.type === "approval.requested" ? "approval" : "question";
      const requestId = event.type === "approval.requested" ? event.approval.approvalId : event.request.requestId;
      return { ref: request.ref, source: "canonical_chat", kind, chatId: binding.chatId, runId: binding.runId,
        dedupeKey: canonicalAttentionKey(binding.runId, kind, requestId), createdAt: request.createdAt, expiresAt: request.expiresAt };
    },
  };
}
