/**
 * Card chat factory mode (spec 2730 "Talking to employees", 2699 amendment).
 * While a card has an active factory run, its chat is the run thread: new
 * messages typed in the chat go to the coordinator instead of starting the
 * chat's own agent, and factory messages and agent replies appear in it.
 * When the run ends, the chat returns to normal.
 *
 * - `wrapOrchestrator` intercepts new turns for chats in factory mode.
 * - `adapter` is the `chat` channel mirror: it writes thread messages into the
 *   chat as committed messages (idempotent on a derived message id), with the
 *   chat's `chat.updated` outbox event in the same transaction.
 * - A deleted chat is skipped by the mirror; the thread keeps the full history.
 */
import { createHash } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { ACTIVE_RUN_STATUSES, type RunStatus } from "@matrix-os/contracts/factory";
import type { CanonicalOwnerScope } from "@matrix-os/contracts";
import type { ChatDatabase } from "../../chat/database.js";
import { jsonb } from "../../chat/records.js";
import { CanonicalChatOrchestrationError, canonicalChatSafeError } from "../../chat/orchestration-errors.js";
import type { FactoryRepository, MessageRow, ThreadRow } from "../store/repository.js";
import type { FactoryMembership } from "./membership.js";
import { truncateBytes } from "./respond-context.js";
import type { FactoryThreads } from "./thread-service.js";
import type { ReceiveMessageResult, ThreadChannelAdapter } from "./types.js";

// The safe messages below are an allowlist the renderers match exactly (packages/ui control-tower/factory-chat.ts).
/** The only answer that means the factory received the message. */
export const FACTORY_MODE_NOTICE = "The factory is working on this card. Your message was passed to it.";
export const FACTORY_CHAT_RATE_LIMITED = "Too many messages. Try again in a minute.";
export const FACTORY_CHAT_TEXT_ONLY = "Messages to the factory are text only, up to 8 KiB.";
export const FACTORY_CHAT_NOT_DELIVERED = "The factory could not take this message. Try again.";
const CHAT_TEXT_BYTES = 8 * 1024;
const CHANNEL_NAMES: Record<string, string> = { control_tower: "Control Tower", slack: "Slack", linear: "Linear", github: "GitHub", chat: "the card chat" };

export interface ChatOutboxWriter {
  /** One chat transaction; its events are delivered after commit. */
  withTransaction<T>(fn: (repository: ChatOutboxTransaction) => Promise<T>): Promise<T>;
}

export interface ChatOutboxTransaction {
  readonly kysely: Kysely<ChatDatabase>;
  appendOutboxEvent(owner: CanonicalOwnerScope, chatId: string, revision: number, eventType: "chat.updated", payload?: Record<string, unknown>): Promise<void>;
}

export interface FactoryChatModeOptions {
  store: FactoryRepository;
  threads: FactoryThreads;
  chatDb: Kysely<ChatDatabase>;
  /** The chat repository; the message and its live `chat.updated` event commit together. */
  chatOutbox?: ChatOutboxWriter;
  membership: FactoryMembership;
  log?: (message: string, error?: unknown) => void;
  now?: () => Date;
}

export interface FactoryModeBinding {
  threadId: string;
  runId: string;
  projectId: string;
}

export interface RouteChatTurnInput {
  userId: string;
  chatId: string;
  clientRequestId: string;
  text: string;
}

export type RouteChatTurnResult = { routed: false } | { routed: true; result: ReceiveMessageResult; chatMessageId: string | null };

interface TurnEntryOrchestrator {
  admitTurn(principal: { userId: string }, owner: CanonicalOwnerScope, chatId: string, input: { clientRequestId: string; parts: unknown }, ...rest: never[]): Promise<unknown>;
  enqueueQueuedTurn(principal: { userId: string }, owner: CanonicalOwnerScope, chatId: string, input: { clientRequestId: string; parts: unknown }, ...rest: never[]): Promise<unknown>;
}

export interface FactoryChatMode {
  /** The active run this chat is the thread of, or null when the chat is in normal mode. */
  bindingForChat(chatId: string): Promise<FactoryModeBinding | null>;
  routeTurn(input: RouteChatTurnInput): Promise<RouteChatTurnResult>;
  readonly adapter: ThreadChannelAdapter;
  wrapOrchestrator<O extends TurnEntryOrchestrator>(orchestrator: O): O;
}

/** The text of a turn's input parts; mentions and attachments are not forwarded. */
export function turnText(parts: unknown): string {
  if (!Array.isArray(parts)) return "";
  return parts.flatMap((part) => (part && typeof part === "object" && (part as { type?: unknown }).type === "text"
    && typeof (part as { text?: unknown }).text === "string" ? [(part as { text: string }).text] : [])).join("\n").trim();
}

/** True when a turn carries a file; the factory takes text only, so the file would be lost. */
function hasAttachment(parts: unknown): boolean {
  return Array.isArray(parts) && parts.some((part) => part && typeof part === "object" && (part as { type?: unknown }).type === "attachment_reference");
}

function chatMessageId(seed: string): string {
  return `msg_factory_${createHash("sha256").update(seed).digest("hex").slice(0, 40)}`;
}

function chatActor(author: string): string {
  return author.replace(/[^A-Za-z0-9_.:-]/g, "_").replace(/^[^A-Za-z0-9]+/, "").slice(0, 160) || "factory";
}

export function createFactoryChatMode(options: FactoryChatModeOptions): FactoryChatMode {
  const { store, threads, chatDb } = options;
  const log = options.log ?? ((message: string, error?: unknown) => console.warn(`[factory-chat-mode] ${message}`, error instanceof Error ? error.name : ""));
  const now = options.now ?? (() => new Date());

  async function bindingForChat(chatId: string): Promise<FactoryModeBinding | null> {
    const thread = await store.threadForChat(chatId);
    if (!thread?.run_id) return null;
    const run = await store.getRun(thread.run_id);
    if (!run || !ACTIVE_RUN_STATUSES.includes(run.status as RunStatus)) return null;
    return { threadId: thread.id, runId: run.id, projectId: run.project_id };
  }

  /** Append one committed message to a chat; a repeat of the same id is a no-op. */
  async function writeChatMessage(input: {
    id: string; chatId: string; role: "user" | "assistant"; purpose: "discussion" | "assistant"; actorId: string; text: string;
  }): Promise<"written" | "exists" | "missing"> {
    const text = truncateBytes(input.text, CHAT_TEXT_BYTES);
    const at = now().toISOString();
    const transact = <T>(fn: (trx: Kysely<ChatDatabase>, outbox?: ChatOutboxTransaction) => Promise<T>): Promise<T> => options.chatOutbox
      ? options.chatOutbox.withTransaction((repository) => fn(repository.kysely, repository)) : chatDb.transaction().execute((trx) => fn(trx));
    return transact(async (trx, outbox) => {
      const chat = await trx.selectFrom("chats").select(["id", "owner_type", "owner_id", "revision"]).where("id", "=", input.chatId)
        .forUpdate().executeTakeFirst();
      if (!chat) return "missing" as const;
      const existing = await trx.selectFrom("chat_messages").select("id").where("id", "=", input.id).executeTakeFirst();
      if (existing) return "exists" as const;
      const latest = await trx.selectFrom("chat_messages").select((eb) => eb.fn.max<number>("seq").as("seq")).where("chat_id", "=", input.chatId).executeTakeFirst();
      const seq = Number(latest?.seq ?? 0) + 1;
      const parts = [{ type: "text", text }];
      await trx.insertInto("chat_messages").values({
        id: input.id, chat_id: input.chatId, seq, role: input.role, state: "committed", turn_id: null, run_id: null, actor_id: input.actorId,
        purpose: input.purpose, parts: jsonb(parts), byte_count: Buffer.byteLength(JSON.stringify(parts)) + 256,
        search_text: text.slice(0, 96 * 1024), created_at: at,
      }).execute();
      const revision = Number(chat.revision) + 1;
      const updated = await trx.updateTable("chats").set({
        revision, message_count: sql<number>`message_count + 1`, last_message_preview: text.slice(0, 280), activity_at: at, updated_at: at,
      }).where("id", "=", input.chatId).where("revision", "=", chat.revision).returning("id").executeTakeFirst();
      if (!updated) throw new Error("chat revision changed");
      const owner = { type: chat.owner_type, ownerId: chat.owner_id } as CanonicalOwnerScope;
      await outbox?.appendOutboxEvent(owner, input.chatId, revision, "chat.updated", { messageId: input.id, seq });
      return "written" as const;
    });
  }

  async function routeTurn(input: RouteChatTurnInput): Promise<RouteChatTurnResult> {
    const binding = await bindingForChat(input.chatId);
    if (!binding) return { routed: false };
    const author = await options.membership.resolve(binding.projectId, { kind: "matrix", userId: input.userId });
    // The request id is scoped to the caller and chat, as normal chat admission scopes it.
    const sourceId = `chat:${createHash("sha256").update(JSON.stringify([input.userId, input.chatId, input.clientRequestId])).digest("hex").slice(0, 48)}`;
    const received = await threads.receiveMessage({
      threadId: binding.threadId, channel: "chat", sourceId, author: author.author, authorName: author.authorName, member: author.member, body: input.text,
    });
    // A duplicate stored on another thread (the chat was re-bound to a new run) was not received here.
    const result: ReceiveMessageResult = received.ok && received.message.thread_id !== binding.threadId ? { ok: false, code: "not_found" } : received;
    let chatMessage: string | null = null;
    // Also on a duplicate: the chat write is idempotent (derived id), so a retry repairs a write that failed after the thread stored the message.
    if (result.ok) {
      const id = chatMessageId(`${input.chatId}:${result.message.id}`);
      const written = await writeChatMessage({
        id, chatId: input.chatId, role: "user", purpose: "discussion", actorId: chatActor(input.userId), text: input.text,
      });
      chatMessage = written === "missing" ? null : id;
    }
    return { routed: true, result, chatMessageId: chatMessage };
  }

  const adapter: ThreadChannelAdapter = {
    channel: "chat",
    mirrorsPeople: true,
    appliesTo: (_message, thread) => Boolean(thread.chat_id),
    async deliver(message: MessageRow, thread: ThreadRow) {
      if (!thread.chat_id) return "skipped";
      const fromFactory = /^(factory|employee|system|agent):/.test(message.author);
      const name = message.author_name ?? message.author;
      const text = fromFactory ? message.body : `${name} via ${CHANNEL_NAMES[message.channel] ?? message.channel}${message.member ? "" : " (not a project member)"}: ${message.body}`;
      const id = chatMessageId(`${thread.chat_id}:${message.id}`);
      const written = await writeChatMessage({
        id, chatId: thread.chat_id, role: fromFactory ? "assistant" : "user",
        purpose: fromFactory ? "assistant" : "discussion", actorId: chatActor(message.author), text,
      });
      return written === "missing" ? { state: "skipped", code: "not_found" } : { state: "delivered", externalId: id };
    },
  };

  async function intercept(principal: { userId: string }, owner: CanonicalOwnerScope, chatId: string, input: { clientRequestId: string; parts: unknown }): Promise<boolean> {
    if (!(await bindingForChat(chatId))) return false;
    // Another owner's chat is left to the original method, which refuses it before anything is written.
    if (!(await chatDb.selectFrom("chats").select("id").where("id", "=", chatId)
      .where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId).executeTakeFirst())) return false;
    const text = turnText(input.parts);
    // The chat's own agent never starts while the factory owns the card; every path below refuses the turn.
    const refuse = (safeMessage: string, retryable: boolean) =>
      new CanonicalChatOrchestrationError(canonicalChatSafeError("chat_busy", safeMessage, retryable), 409);
    if (!text || hasAttachment(input.parts)) throw refuse(FACTORY_CHAT_TEXT_ONLY, false);
    // A failed chat write rolls back; the same clientRequestId retries it (the thread side is idempotent).
    const routed = await routeTurn({ userId: principal.userId, chatId, clientRequestId: input.clientRequestId, text }).catch((error: unknown) => {
      log("chat message not written", error);
      throw refuse(FACTORY_CHAT_NOT_DELIVERED, true);
    });
    if (!routed.routed) return false;
    if (routed.result.ok) throw refuse(FACTORY_MODE_NOTICE, false);
    if (routed.result.code === "rate_limited") throw refuse(FACTORY_CHAT_RATE_LIMITED, true);
    if (routed.result.code === "payload_too_large") throw refuse(FACTORY_CHAT_TEXT_ONLY, false);
    log(`chat message not delivered to the factory: ${routed.result.code}`);
    throw refuse(FACTORY_CHAT_NOT_DELIVERED, true);
  }

  return {
    bindingForChat,
    routeTurn,
    adapter,
    wrapOrchestrator(orchestrator) {
      return new Proxy(orchestrator, {
        get(target, property) {
          if (property === "admitTurn" || property === "enqueueQueuedTurn") {
            const original = (target[property] as (...args: unknown[]) => Promise<unknown>).bind(target);
            return async (principal: { userId: string }, owner: CanonicalOwnerScope, chatId: string, input: { clientRequestId: string; parts: unknown }, ...rest: unknown[]) => {
              if (await intercept(principal, owner, chatId, input)) return undefined;
              return original(principal, owner, chatId, input, ...rest);
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  };
}
