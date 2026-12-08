import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { matrixChatHandoffUrl } from "@matrix-os/contracts";
import type { WhatsAppAgentClient, WhatsAppAgentCheckpoint } from "../whatsapp/agent-client.js";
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

const IncomingSchema = z.object({ kind: z.literal("incoming"), text: z.string().max(4096).optional(), username: z.string().max(64).nullable() }).strict();
const RunSchema = z.object({ kind: z.literal("run"), owner: z.string().max(160), connectionId: z.string().max(160),
  checkpoint: z.object({ machineId: z.string().max(160), chatId: z.string().max(160), runId: z.string().max(160) }).strict() }).strict();
const ReplySchema = z.object({ kind: z.literal("reply"), text: z.string().min(1).max(4096) }).strict();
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
    await repo.enqueue({ id: `tg:${update.data.update_id}`, sender: String(message.from.id), expiresAt: now() + 86_400_000,
      payload: { kind: "incoming", text: message.text, username: message.from.username ?? null } });
  }

  async function deliver(job: TelegramJob, text: string): Promise<void> {
    if (!await deps.enabled()) { await repo.finish(job.id, job.fence, "failed"); return; }
    if (!await repo.checkpoint(job.id, job.fence, { kind: "reply", text })) return;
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
    if (payload.kind === "reply") { await deliver(job, payload.text); return; }
    if (!await deps.enabled()) { await repo.finish(job.id, job.fence, "failed"); return; }
    if (payload.kind === "run") {
      const current = await repo.getConnectionBySender(job.sender);
      if (current?.owner !== payload.owner || current.id !== payload.connectionId) { await repo.finish(job.id, job.fence, "failed"); return; }
      const result = await agent.poll(payload.owner, payload.checkpoint as WhatsAppAgentCheckpoint);
      if (result.state === "pending") { await repo.retry(job.id, job.fence, 2_000); return; }
      if (result.state === "approval" && deps.approvalLink) {
        await deliver(job, approvalText(result.approval.title, await deps.approvalLink({ owner: payload.owner, ...payload.checkpoint, approval: result.approval })));
        return;
      }
      const chatUrl = matrixChatHandoffUrl(deps.publicUrl, payload.checkpoint.chatId);
      await deliver(job, result.state === "complete" ? result.text || TELEGRAM_TEXT.finished : TELEGRAM_TEXT.attention(chatUrl));
      return;
    }
    const text = payload.text?.trim() ?? "";
    if (/^stop$/i.test(text) || text === "/stop") {
      await deliver(job, await repo.disconnect({ telegramUserId: job.sender }) ? TELEGRAM_TEXT.stopped : TELEGRAM_TEXT.notLinked);
      return;
    }
    const start = /^\/start(?:@\w+)?(?:\s+([A-Za-z0-9_-]{1,64}))?$/.exec(text);
    if (start?.[1]) {
      const bound = await repo.bindStart(start[1], job.sender, payload.username);
      await deliver(job, bound === "bound" ? TELEGRAM_TEXT.bound(payload.username ? `@${payload.username}` : "this chat") : TELEGRAM_TEXT.linkRejected);
      return;
    }
    const connection = await repo.getConnectionBySender(job.sender);
    if (!connection) { await deliver(job, TELEGRAM_TEXT.unlinked); return; }
    if (!text) { await deliver(job, TELEGRAM_TEXT.textOnly); return; }
    if (start) { await deliver(job, TELEGRAM_TEXT.linked); return; }
    const checkpoint = await agent.start({ owner: connection.owner, sender: `tg:${job.sender}`, messageId: job.id, text,
      ...(connection.chatId && connection.machineId ? { chatId: connection.chatId, machineId: connection.machineId } : {}) },
      async () => (await repo.getConnectionBySender(job.sender))?.id === connection.id);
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
      if (job.attempts >= 5) await deliver(job, TELEGRAM_TEXT.unavailable);
      else await repo.retry(job.id, job.fence, Math.min(30_000, 1_000 * 2 ** job.attempts));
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
