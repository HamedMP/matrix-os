import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { matrixChatHandoffUrl } from "@matrix-os/contracts";
import { WhatsAppPreparedAdmissionSchema, type WhatsAppAgentClient, type WhatsAppAgentCheckpoint } from "../whatsapp/agent-client.js";
import { TelegramSendError, type TelegramBotApi } from "./bot-api.js";
import type { TelegramConfig } from "./config.js";
import type { TelegramJob, TelegramRepository } from "./repository.js";
import { approvalText } from "../whatsapp/service.js";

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

/** `connectionId` pins the link that existed when the message arrived; a later link never runs older text. */
const IncomingSchema = z.object({ kind: z.literal("incoming"), text: z.string().max(4096).optional(), username: z.string().max(64).nullable(),
  connectionId: z.string().max(160).nullable().default(null), failures: z.number().int().min(0).max(10).optional(),
  /** Saved before submission, so a retry after a lost response re-sends the exact accepted request. */
  preparedAdmission: WhatsAppPreparedAdmissionSchema.optional() }).strict();
const RunSchema = z.object({ kind: z.literal("run"), owner: z.string().max(160), connectionId: z.string().max(160),
  checkpoint: z.object({ machineId: z.string().max(160), chatId: z.string().max(160), runId: z.string().max(160) }).strict(),
  failures: z.number().int().min(0).max(10).optional(), notified: z.array(z.string().max(160)).max(20).optional() }).strict();
/** A reply carries the link it answers, so an unlink before sending cancels it. */
const ReplySchema = z.object({ kind: z.literal("reply"), text: z.string().min(1).max(4096), connectionId: z.string().max(160).nullable().default(null) }).strict();
export class TelegramAdmissionError extends Error { constructor() { super("Telegram admission unavailable"); this.name = "TelegramAdmissionError"; } }
const PayloadSchema = z.discriminatedUnion("kind", [IncomingSchema, RunSchema, ReplySchema]);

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
  approvalLink?: (input: { owner: string; machineId: string; chatId: string; runId: string; approval: import('../whatsapp/agent-client.js').WhatsAppAgentApproval }) => Promise<string>;
}) {
  const { repository: repo, agent, api } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.logError ?? ((error: unknown) => console.warn("[telegram] delivery failed", error instanceof Error ? error.name : "UnknownError"));
  let stopped = false;
  let active: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastCleanup = 0;

  async function ingest(raw: unknown): Promise<void> {
    if (!await deps.enabled()) return;
    const update = UpdateSchema.safeParse(raw);
    const message = update.success ? update.data.message : undefined;
    // Private chats with people only; groups, channels and bots are ignored.
    if (!update.success || !message || message.from.is_bot || message.chat.type !== "private" || message.chat.id !== message.from.id) return;
    const sender = String(message.from.id);
    const id = `tg:${update.data.update_id}`;
    const text = message.text?.trim() ?? "";
    // R-W4: STOP unlinks immediately at admission, revoking queued and in-flight work, then confirms once.
    if (/^stop$/i.test(text) || text === "/stop") {
      // A retried STOP sent before the current link must not remove that newer link.
      const current = await repo.getConnectionBySender(sender);
      const removed = current && current.createdAt > message.date * 1000 ? false : await repo.disconnect({ telegramUserId: sender });
      const queued = await repo.enqueue({ id, sender, expiresAt: now() + 86_400_000, notice: true,
        payload: { kind: "reply", text: removed ? TELEGRAM_TEXT.stopped : TELEGRAM_TEXT.notLinked, connectionId: null } });
      if (queued === "full") throw new TelegramAdmissionError();
      return;
    }
    const connection = await repo.getConnectionBySender(sender);
    const queued = await repo.enqueue({ id, sender, expiresAt: now() + 86_400_000,
      payload: { kind: "incoming", text: message.text, username: message.from.username ?? null, connectionId: connection?.id ?? null } });
    // Nothing stored: answer non-2xx so Telegram retries instead of losing the message.
    if (queued === "full") throw new TelegramAdmissionError();
    if (queued === "rate_limited") {
      await repo.enqueue({ id: `tg:slow:${sender}:${Math.floor(now() / 60_000)}`, sender, expiresAt: now() + 60_000, notice: true,
        payload: { kind: "reply", text: TELEGRAM_TEXT.slowDown, connectionId: null } });
    }
  }

  async function deliver(job: TelegramJob, text: string, connectionId: string | null = null): Promise<void> {
    if (!await deps.enabled()) { await repo.finish(job.id, job.fence, "failed"); return; }
    // An answer for a link that was removed (or replaced) is never sent to the old account.
    if (connectionId && (await repo.getConnectionBySender(job.sender))?.id !== connectionId) { await repo.finish(job.id, job.fence, "failed"); return; }
    if (!await repo.checkpoint(job.id, job.fence, { kind: "reply", text, connectionId })) return;
    if (!await repo.markSending(job.id, job.fence)) return;
    try {
      await api.sendMessage(job.sender, text);
      await repo.finish(job.id, job.fence, "complete");
    } catch (error: unknown) {
      log(error);
      // An ambiguous send is never repeated (546 rule).
      await repo.finish(job.id, job.fence, error instanceof TelegramSendError && !error.ambiguous ? "failed" : "unknown");
    }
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
      if (result.state === "pending") { if (await repo.checkpoint(job.id, job.fence, { ...payload, failures: 0 })) await repo.retry(job.id, job.fence, 2_000); return; }
      if (result.state === "approval" && deps.approvalLink) {
        if (payload.notified?.includes(result.approval.approvalId)) {
          if (await repo.checkpoint(job.id, job.fence, { ...payload, failures: 0 })) await repo.retry(job.id, job.fence, 5_000);
          return;
        }
        const url = await deps.approvalLink({ owner: payload.owner, ...payload.checkpoint, approval: result.approval });
        await repo.enqueue({ id: `${job.id}:after:${result.approval.approvalId}`.slice(0, 200), sender: job.sender, expiresAt: job.expiresAt, notice: true,
          payload: { ...payload, notified: [...(payload.notified ?? []), result.approval.approvalId].slice(-20) } });
        await deliver(job, approvalText(result.approval.title, url), payload.connectionId);
        return;
      }
      const chatUrl = matrixChatHandoffUrl(deps.publicUrl, payload.checkpoint.chatId);
      await deliver(job, result.state === "complete" ? result.text || TELEGRAM_TEXT.finished : TELEGRAM_TEXT.attention(chatUrl), payload.connectionId);
      return;
    }
    const text = payload.text?.trim() ?? "";
    const start = /^\/start(?:@\w+)?(?:\s+([A-Za-z0-9_-]{1,64}))?$/.exec(text);
    if (start?.[1]) {
      const bound = await repo.bindStart(start[1], job.sender, payload.username);
      await deliver(job, bound === "bound" ? TELEGRAM_TEXT.bound(payload.username ? `@${payload.username}` : "this chat") : TELEGRAM_TEXT.linkRejected);
      return;
    }
    const connection = await repo.getConnectionBySender(job.sender);
    // Text sent before linking, or under an earlier link, never becomes an AI request.
    if (!payload.connectionId || !connection) { await deliver(job, TELEGRAM_TEXT.unlinked); return; }
    if (connection.id !== payload.connectionId) { await repo.finish(job.id, job.fence, "failed"); return; }
    if (!text) { await deliver(job, TELEGRAM_TEXT.textOnly); return; }
    if (start) { await deliver(job, TELEGRAM_TEXT.linked); return; }
    const stillAllowed = async () => await deps.enabled() && (await repo.getConnectionBySender(job.sender))?.id === connection.id;
    const checkpoint = await agent.start({ owner: connection.owner, sender: `tg:${job.sender}`, messageId: job.id, text,
      ...(payload.preparedAdmission ? { preparedAdmission: payload.preparedAdmission } : {}),
      ...(connection.chatId && connection.machineId ? { chatId: connection.chatId, machineId: connection.machineId } : {}) },
      // Switching Telegram off (or unlinking) stops a turn that is still being prepared.
      stillAllowed,
      async (preparedAdmission) => await stillAllowed() && await repo.checkpoint(job.id, job.fence, { ...job.payload, preparedAdmission }));
    await repo.bindChat(connection.owner, connection.id, checkpoint.machineId, checkpoint.chatId);
    const run = { kind: "run", owner: connection.owner, connectionId: connection.id,
      checkpoint: { machineId: checkpoint.machineId, chatId: checkpoint.chatId, runId: checkpoint.runId } };
    if (await repo.checkpoint(job.id, job.fence, run)) await repo.retry(job.id, job.fence, 0);
  }

  async function work(): Promise<void> {
    if (now() - lastCleanup >= 60_000) { await repo.cleanup(); lastCleanup = now(); }
    const job = await repo.lease();
    if (!job) return;
    try { await process(job); }
    catch (error: unknown) {
      log(error);
      // Count consecutive failures only; successful polls reset the count.
      const failures = (typeof job.payload.failures === "number" ? job.payload.failures : 0) + 1;
      const connectionId = typeof job.payload.connectionId === "string" ? job.payload.connectionId : null;
      if (failures >= 5) await deliver(job, TELEGRAM_TEXT.unavailable, connectionId);
      else if (await repo.checkpoint(job.id, job.fence, { ...job.payload, failures })) await repo.retry(job.id, job.fence, Math.min(30_000, 1_000 * 2 ** failures));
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
