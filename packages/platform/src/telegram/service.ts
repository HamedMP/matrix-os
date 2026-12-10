import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { matrixChatHandoffUrl } from "@matrix-os/contracts";
import { WhatsAppAgentClientError, WhatsAppPreparedAdmissionSchema, type WhatsAppAgentClient, type WhatsAppAgentCheckpoint } from "../whatsapp/agent-client.js";
import { TelegramSendError, type TelegramBotApi } from "./bot-api.js";
import type { TelegramConfig } from "./config.js";
import type { TelegramJob, TelegramRepository } from "./repository.js";
import { approvalHandoffText, approvalText } from "../whatsapp/service.js";

/** Spec 2795 C2 (R-T1-R-T3, Figma 41.4): the Telegram rabbit routes to the owner's canonical Chat, like WhatsApp. */
export const TELEGRAM_TEXT = {
  bound: (handle: string) => `Almost there. Open Matrix and confirm linking ${handle}.`,
  linkRejected: "That link didn't work. Get a new one in Matrix Settings > Messaging > Telegram.",
  unlinked: "Link this chat from Matrix Settings > Messaging > Telegram first.",
  stopped: "Unlinked from Matrix. You can link again from Matrix Settings > Messaging.",
  notLinked: "This chat isn't linked to Matrix.",
  slowDown: "That's a lot of messages at once. Wait a minute, then send the rest.",
  linked: "You're linked. Send a message to talk to Matrix. Reply STOP to unlink.",
  textOnly: "Matrix on Telegram accepts text for now. Send your request as text.",
  attention: (url: string) => `Matrix needs you. Open this Chat to continue:\n${url}`,
  finished: "Matrix finished. Open Matrix to view the Chat.",
  unavailable: "Matrix is temporarily unavailable. Try again in a moment.",
} as const;

const UpdateSchema = z.object({
  update_id: z.number().int().nonnegative(),
  message: z.object({
    message_id: z.number().int(),
    date: z.number().int().positive(),
    from: z.object({ id: z.number().int().positive(), is_bot: z.boolean(), username: z.string().max(64).optional() }).passthrough(),
    chat: z.object({ id: z.number().int(), type: z.string().max(32) }).passthrough(),
    text: z.string().max(4096).optional(),
  }).passthrough().optional(),
}).passthrough();

const START_COMMAND = /^\/start(?:@\w+)?(?:\s+([A-Za-z0-9_-]{1,64}))?$/;
const APPROVAL_POLL_DELAY_MS = 5_000;
const BUSY_CHAT_RETRY_DELAY_MS = 5_000;
const MAX_APPROVAL_NOTICE_ATTEMPTS = 5;
const FailuresSchema = z.number().int().min(0).max(10).optional();
/** `connectionId` pins the current link only when it predates the provider's send time. */
const IncomingSchema = z.object({ kind: z.literal("incoming"), text: z.string().max(4096).optional(), username: z.string().max(64).nullable(),
  connectionId: z.string().max(160).nullable().default(null), failures: FailuresSchema,
  /** Saved before submission, so a retry after a lost response re-sends the exact accepted request. */
  preparedAdmission: WhatsAppPreparedAdmissionSchema.optional() }).strict();
const RunSchema = z.object({ kind: z.literal("run"), owner: z.string().max(160), connectionId: z.string().max(160),
  checkpoint: z.object({ machineId: z.string().max(160), chatId: z.string().max(160), runId: z.string().max(160) }).strict(),
  failures: FailuresSchema, notified: z.array(z.string().max(160)).max(20).optional(),
  noticeRetry: z.object({ approvalId: z.string().max(160), attempts: z.number().int().min(1).max(MAX_APPROVAL_NOTICE_ATTEMPTS + 1) }).strict().optional() }).strict();
type ApprovalNotice = { run: z.infer<typeof RunSchema>; approvalId: string; attempt: number };
/** A reply carries the link it answers, so an unlink before sending cancels it. */
const ReplySchema = z.object({ kind: z.literal("reply"), text: z.string().min(1).max(4096), connectionId: z.string().max(160).nullable().default(null),
  failures: FailuresSchema }).strict();
export class TelegramAdmissionError extends Error { constructor() { super("Telegram admission unavailable"); this.name = "TelegramAdmissionError"; } }
const PayloadSchema = z.discriminatedUnion("kind", [IncomingSchema, RunSchema, ReplySchema]);
class TelegramCheckpointOutcomeUnknown extends Error {
  constructor(cause: unknown) { super("Telegram checkpoint outcome is unknown", { cause }); this.name = "TelegramCheckpointOutcomeUnknown"; }
}

function constantTimeIncludes(candidates: string[], value: string | undefined): boolean {
  if (!value) return false;
  const received = Buffer.from(value);
  let matched = false;
  for (const candidate of candidates) {
    const expected = Buffer.from(candidate);
    if (expected.length === received.length && timingSafeEqual(expected, received)) matched = true;
  }
  return matched;
}

export function createTelegramService(deps: {
  config: TelegramConfig; repository: TelegramRepository; agent: WhatsAppAgentClient; api: TelegramBotApi;
  /** `messaging_telegram_rabbit` kill switch (fail closed). */
  enabled: () => Promise<boolean>;
  publicUrl: string; now?: () => number; logError?: (error: unknown) => void;
  /** R-W7 / R-T3: approval links, the same as WhatsApp. */
  approvalLink?: (input: import('../messaging-rabbit/approval-links.js').ApprovalLinkRequest) => Promise<string | null>;
}) {
  const { repository: repo, agent, api } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.logError ?? ((error: unknown) => console.warn("[telegram] delivery failed", error instanceof Error ? error.name : "UnknownError"));
  let stopped = false;
  let active: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastCleanup = 0;

  async function ingest(raw: unknown): Promise<void> {
    const update = UpdateSchema.safeParse(raw);
    const message = update.success ? update.data.message : undefined;
    // Private chats with people only; groups, channels and bots are ignored.
    if (!update.success || !message || message.from.is_bot || message.chat.type !== "private" || message.chat.id !== message.from.id) return;
    const sender = String(message.from.id);
    const id = `tg:${update.data.update_id}`;
    const text = message.text?.trim() ?? "";
    const on = await deps.enabled();
    // R-W4: STOP unlinks immediately at admission, revoking queued and in-flight work, then confirms once.
    // It is honoured while the kill switch is off too: the link is revoked, nothing runs and nothing is sent.
    if (/^stop$/i.test(text) || text === "/stop") {
      // The unlink, this update's receipt and the confirmation commit together; a retried STOP sent
      // before the current link leaves that newer link alone.
      await repo.stop({ id, telegramUserId: sender, sentAtSeconds: message.date, expiresAt: now() + 86_400_000,
        confirmation: on ? (removed) => ({ kind: "reply", text: removed ? TELEGRAM_TEXT.stopped : TELEGRAM_TEXT.notLinked, connectionId: null }) : null });
      return;
    }
    if (!on) return;
    const connection = await repo.getConnectionBySender(sender);
    // Telegram dates have second precision. The confirmation second is ambiguous.
    const connectionId = connection && message.date * 1000 > connection.createdAt ? connection.id : null;
    const expectedConnectionId = connection?.id ?? null;
    // The unlinked notice only needs a receipt. A Start code is the sole unlinked input used by the worker.
    const retainInput = connectionId !== null || Boolean(START_COMMAND.exec(text)?.[1]);
    const queued = await repo.enqueue({ id, sender, expectedConnectionId, expiresAt: now() + 86_400_000,
      payload: { kind: "incoming", text: retainInput ? message.text : undefined, username: retainInput ? message.from.username ?? null : null, connectionId } });
    // Nothing stored: answer non-2xx so Telegram retries instead of losing the message.
    if (queued === "full") throw new TelegramAdmissionError();
    if (queued === "rate_limited") {
      await repo.enqueue({ id: `tg:slow:${sender}:${Math.floor(now() / 60_000)}`, sender, expectedConnectionId, expiresAt: now() + 60_000, notice: true,
        payload: { kind: "reply", text: TELEGRAM_TEXT.slowDown, connectionId: null } });
    }
  }

  /** Same discipline as WhatsApp: the in-memory payload always equals the last confirmed checkpoint. */
  async function saveCheckpoint(job: TelegramJob, payload: Record<string, unknown>): Promise<boolean> {
    let saved: boolean;
    try { saved = await repo.checkpoint(job.id, job.fence, payload); }
    catch (error: unknown) { throw new TelegramCheckpointOutcomeUnknown(error); }
    // Error recovery must build on confirmed progress (a saved admission, a run), never the original leased input.
    if (saved) job.payload = payload;
    return saved;
  }

  async function deliver(job: TelegramJob, text: string, connectionId: string | null, notice?: ApprovalNotice): Promise<void> {
    if (!await deps.enabled()) { await repo.finish(job.id, job.fence, "failed"); return; }
    // An answer for a link that was removed (or replaced) is never sent to the old account.
    if (connectionId && (await repo.getConnectionBySender(job.sender))?.id !== connectionId) { await repo.finish(job.id, job.fence, "failed"); return; }
    // Record a possible delivery at the send fence in the same row, even when the queue is full.
    const continuation = notice ? { ...notice.run, failures: 0, noticeRetry: undefined,
      notified: [...(notice.run.notified ?? []), notice.approvalId].slice(-20) } : undefined;
    if (!await repo.markSending(job.id, job.fence, continuation)) return;
    let outcome: "complete" | "failed" | "unknown" = "complete";
    try {
      await api.sendMessage(job.sender, text);
    } catch (error: unknown) {
      log(error);
      // An ambiguous send is never repeated (546 rule).
      outcome = error instanceof TelegramSendError && !error.ambiguous ? "failed" : "unknown";
    }
    if (!notice) { await repo.finish(job.id, job.fence, outcome); return; }
    if (outcome === "failed") {
      // Only a confirmed rejection can clear the possible-delivery marker, atomically with requeueing.
      const { run, approvalId, attempt } = notice;
      const exhausted = attempt > MAX_APPROVAL_NOTICE_ATTEMPTS;
      if (exhausted) log(Object.assign(new Error("Telegram approval handoff exhausted"), { name: "ApprovalHandoffExhausted" }));
      await repo.retry(job.id, job.fence, Math.min(30_000, APPROVAL_POLL_DELAY_MS * 2 ** (attempt - 1)), {
        state: "sending", payload: { ...run, failures: 0,
          // Preserve the predecessor's checkpoint format. A closed notice with a retry count records confirmed exhaustion.
          ...(exhausted ? { notified: continuation!.notified } : {}),
          noticeRetry: { approvalId, attempts: Math.min(attempt, MAX_APPROVAL_NOTICE_ATTEMPTS) } },
      });
    } else await repo.retry(job.id, job.fence, APPROVAL_POLL_DELAY_MS, { state: "sending" });
  }

  async function reply(job: TelegramJob, text: string, connectionId: string | null = null): Promise<void> {
    if (await saveCheckpoint(job, { kind: "reply", text, connectionId })) await deliver(job, text, connectionId);
  }

  async function process(job: TelegramJob): Promise<void> {
    const parsed = PayloadSchema.safeParse(job.payload);
    if (!parsed.success || job.expiresAt <= now()) { await repo.finish(job.id, job.fence, "failed"); return; }
    const payload = parsed.data;
    if (payload.kind === "reply") { await deliver(job, payload.text, payload.connectionId); return; }
    if (!await deps.enabled()) { await repo.finish(job.id, job.fence, "failed"); return; }
    if (payload.kind === "run") {
      const current = await repo.getConnectionBySender(job.sender);
      if (current?.owner !== payload.owner || current.id !== payload.connectionId) { await repo.finish(job.id, job.fence, "failed"); return; }
      const result = await agent.poll(payload.owner, payload.checkpoint as WhatsAppAgentCheckpoint);
      // A healthy poll resets the consecutive-failure count.
      if (result.state === "pending") { if (await saveCheckpoint(job, { ...payload, failures: 0 })) await repo.retry(job.id, job.fence, 2_000); return; }
      const chatUrl = matrixChatHandoffUrl(deps.publicUrl, payload.checkpoint.chatId);
      if (result.state === "approval") {
        job.approvalPoll = true;
        const { approvalId } = result.approval;
        const attempts = payload.noticeRetry?.approvalId === approvalId ? payload.noticeRetry.attempts : 0;
        if (payload.notified?.includes(approvalId) || attempts > MAX_APPROVAL_NOTICE_ATTEMPTS) {
          if (await saveCheckpoint(job, { ...payload, failures: 0 })) {
            await repo.retry(job.id, job.fence, APPROVAL_POLL_DELAY_MS, { approvalPoll: true });
          }
          return;
        }
        const url = result.approval.risk !== "high" && attempts < MAX_APPROVAL_NOTICE_ATTEMPTS
          ? await deps.approvalLink?.({ owner: payload.owner, connectionId: payload.connectionId, ...payload.checkpoint, approval: result.approval }) : null;
        await deliver(job, url ? approvalText(result.approval.title, url) : approvalHandoffText(chatUrl), payload.connectionId,
          { run: payload, approvalId, attempt: attempts + 1 });
        return;
      }
      const text = result.state === "complete" ? result.text || TELEGRAM_TEXT.finished : TELEGRAM_TEXT.attention(chatUrl);
      await reply(job, text, payload.connectionId);
      return;
    }
    const text = payload.text?.trim() ?? "";
    const start = START_COMMAND.exec(text);
    if (start?.[1]) {
      const bound = await repo.bindStart(start[1], job.sender, payload.username);
      await reply(job, bound === "bound" ? TELEGRAM_TEXT.bound(payload.username ? `@${payload.username}` : "this chat") : TELEGRAM_TEXT.linkRejected);
      return;
    }
    const connection = await repo.getConnectionBySender(job.sender);
    // Text sent before linking, or under an earlier link, never becomes an AI request.
    if (!payload.connectionId || !connection) { await reply(job, TELEGRAM_TEXT.unlinked); return; }
    if (connection.id !== payload.connectionId) { await repo.finish(job.id, job.fence, "failed"); return; }
    if (!text) { await reply(job, TELEGRAM_TEXT.textOnly); return; }
    if (start) { await reply(job, TELEGRAM_TEXT.linked); return; }
    const stillAllowed = async () => await deps.enabled() && (await repo.getConnectionBySender(job.sender))?.id === connection.id;
    const checkpoint = await agent.start({ owner: connection.owner, sender: `tg:${job.sender}`, messageId: job.id, text,
      ...(payload.preparedAdmission ? { preparedAdmission: payload.preparedAdmission } : {}),
      ...(connection.chatId && connection.machineId ? { chatId: connection.chatId, machineId: connection.machineId } : {}) },
      // Switching Telegram off (or unlinking) stops a turn that is still being prepared.
      stillAllowed,
      // The saved admission also replaces the in-memory payload, so a failure after this point retries with it.
      async (preparedAdmission) => await stillAllowed() && await saveCheckpoint(job, { ...job.payload, preparedAdmission }));
    await repo.bindChat(connection.owner, connection.id, checkpoint.machineId, checkpoint.chatId);
    const run = { kind: "run", owner: connection.owner, connectionId: connection.id,
      checkpoint: { machineId: checkpoint.machineId, chatId: checkpoint.chatId, runId: checkpoint.runId } };
    if (await saveCheckpoint(job, run)) await repo.retry(job.id, job.fence, 0);
  }

  async function work(): Promise<void> {
    if (now() - lastCleanup >= 60_000) { await repo.cleanup(); lastCleanup = now(); }
    const job = await repo.lease();
    if (!job) return;
    try { await process(job); }
    catch (error: unknown) {
      if (job.payload.kind === "incoming" && error instanceof WhatsAppAgentClientError && error.code === "chat_busy") {
        // The preceding canonical Run still owns the Chat. Keep this inbound turn in FIFO until it can be admitted.
        await repo.retry(job.id, job.fence, BUSY_CHAT_RETRY_DELAY_MS);
        return;
      }
      log(error);
      // A rejected write can follow a committed checkpoint. Leave the lease to expire so the next worker
      // reads the persisted progress; writing the local payload here could undo it.
      if (error instanceof TelegramCheckpointOutcomeUnknown) return;
      // Count consecutive failures only; successful polls reset the count.
      const failures = (typeof job.payload.failures === "number" ? job.payload.failures : 0) + 1;
      const connectionId = typeof job.payload.connectionId === "string" ? job.payload.connectionId : null;
      if (failures >= 5) {
        if (job.payload.kind === "reply") await repo.finish(job.id, job.fence, "failed");
        else await reply(job, TELEGRAM_TEXT.unavailable, connectionId);
      } else if (await saveCheckpoint(job, { ...job.payload, failures })) {
        await repo.retry(job.id, job.fence, Math.min(30_000, 1_000 * 2 ** failures), { approvalPoll: job.approvalPoll });
      }
    }
  }
  async function tick(): Promise<void> {
    if (stopped) return;
    if (active) return active;
    active = work().catch(log).finally(() => { active = undefined; });
    await active;
  }
  function start(): void {
    if (stopped || timer) return;
    const schedule = () => {
      timer = setTimeout(() => { timer = undefined; void tick().finally(() => { if (!stopped) schedule(); }); }, 1_000);
      timer.unref();
    };
    schedule();
  }
  async function shutdown(): Promise<void> { stopped = true; if (timer) clearTimeout(timer); timer = undefined; await active; }

  /** `POST /webhooks/telegram/:pathSecret`, verified with the path secret and `X-Telegram-Bot-Api-Secret-Token`. */
  function webhook(): Hono {
    const app = new Hono();
    app.post("/webhooks/telegram/:pathSecret", bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "invalid" }, 413) }), async (c) => {
      if (!constantTimeIncludes(deps.config.pathSecrets, c.req.param("pathSecret"))
        || !constantTimeIncludes(deps.config.webhookSecrets, c.req.header("x-telegram-bot-api-secret-token"))) return c.json({ error: "forbidden" }, 401);
      let body: unknown;
      try { body = await c.req.json(); } catch (error: unknown) {
        if (error instanceof Error && error.name === "BodyLimitError") throw error;
        return c.json({ error: "invalid" }, 400);
      }
      try { await ingest(body); }
      catch (error: unknown) {
        // TelegramAdmissionError (queue full) and database errors both ask Telegram to retry.
        console.warn("[telegram] webhook admission failed", error instanceof Error ? error.name : "UnknownError");
        // Telegram retries non-2xx deliveries; the update_id keeps the retry idempotent.
        return c.json({ error: "unavailable" }, 503);
      }
      return c.json({ ok: true });
    });
    return app;
  }
  return { ingest, tick, start, shutdown, webhook };
}
export type TelegramService = ReturnType<typeof createTelegramService>;
