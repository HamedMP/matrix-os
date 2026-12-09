import { sql, type Kysely, type Transaction } from "kysely";
import { CanonicalChatMemoryRememberedPayloadSchema, MemoryKindSchema, MemoryContentSchema, MemoryScopeSchema, type MemoryItem } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { groundedIn } from "../bots/memory-service.js";
import type { ChatRepository } from "../chat/repository.js";
import { ws5GateEnabled } from "../chat/ws5-gates.js";
import { chatSharedThroughScope, readMemoryForChatRun } from "./chat-sharing.js";
import { MemoryConflictError, MemoryNotStoredError } from "./errors.js";
import { decideLearning, LEARNING_REFUSAL_TEXT, type LearningRefusal } from "./learning-policy.js";
import { memoryContentHash, type MemoryOwner, type MemoryRepository } from "./repository.js";

export const MemoryRememberToolInputSchema = z.object({
  content: MemoryContentSchema,
  kind: MemoryKindSchema.default("fact"),
  scope: MemoryScopeSchema.default("everywhere"),
}).strict();
export type MemoryRememberToolInput = z.input<typeof MemoryRememberToolInputSchema>;

export type MemoryRememberOutcome =
  | { stored: true; created: boolean; state: "active" | "suggested"; item: MemoryItem | null }
  | { stored: false; reason: LearningRefusal; text: string };

/** How many of the owner's recent messages a fact is grounded against. */
const GROUNDING_MESSAGES = 50;

interface RunChat { id: string; revision: string; title: string; memory_learning: "on" | "off"; collaboration: unknown; project_id: string | null }

/**
 * The chat a delegated call belongs to: a chat run (Claude chat grants name the canonical run) or the chat a Core
 * grant was bound to when a canonical Codex/OpenCode run launched it. Ownership is always checked in SQL.
 */
export type MemoryChatRef = { runId: string } | { chatId: string };
const chatOf = (ref: MemoryChatRef) => "chatId" in ref
  ? sql`c.id = ${ref.chatId}` : sql`c.id = (SELECT r.chat_id FROM chat_runs r WHERE r.id = ${ref.runId})`;

/**
 * `memory_remember` for chat runs and the owner (spec 2783 C2). The chat row is read FOR SHARE first, so a
 * "Remember this chat" switch flipped mid-run wins (lock order: chat, then memory). No network or AI call runs inside
 * the transaction.
 */
export class MemoryLearningService {
  constructor(
    private readonly chats: ChatRepository,
    private readonly memory: MemoryRepository,
    private readonly env: Readonly<Record<string, string | undefined>> = process.env,
  ) {}

  private get db(): Kysely<unknown> { return this.chats.kysely as unknown as Kysely<unknown>; }

  async remember(owner: MemoryOwner, run: MemoryChatRef | null, inputValue: MemoryRememberToolInput, delegated = false): Promise<MemoryRememberOutcome> {
    const input = MemoryRememberToolInputSchema.parse(inputValue);
    return this.chats.withTransaction(async (scoped) => {
      const tx = scoped.kysely as unknown as Transaction<unknown>;
      const chat = run ? await this.runChat(tx, owner, run) : null;
      const settings = await sql<{ paused: boolean }>`SELECT paused FROM memory_settings
        WHERE owner_type=${owner.type} AND owner_id=${owner.ownerId}`.execute(tx);
      const suppressed = await sql`SELECT 1 FROM memory_suppressions WHERE owner_type=${owner.type} AND owner_id=${owner.ownerId}
        AND content_hash=${memoryContentHash(input.content)}`.execute(tx);
      const grounded = chat ? await this.grounded(tx, owner, chat.id, input.content) : false;
      const decision = decideLearning({
        hostEnabled: ws5GateEnabled("chat_memory_learning", this.env),
        paused: settings.rows[0]?.paused === true,
        chatLearning: chat ? chat.memory_learning : null,
        sharedChat: chat ? chat.collaboration !== null || await chatSharedThroughScope(tx, owner, chat.id) : false,
        suppressed: suppressed.rows.length > 0,
        grounded,
      });
      if (!decision.store) return { stored: false as const, reason: decision.reason, text: LEARNING_REFUSAL_TEXT[decision.reason] };
      const state = input.scope === "project" && !chat?.project_id ? "suggested" : decision.state;
      try {
        const result = await this.memory.remember(owner, {
          content: input.content, kind: input.kind,
          scope: input.scope === "project" && !chat?.project_id ? "everywhere" : input.scope,
          ...(input.scope === "project" && chat?.project_id ? { scopeRef: chat.project_id } : {}),
          source: chat ? { kind: "chat", ref: chat.id, label: chat.title.slice(0, 200) || "a chat" } : { kind: "app", label: "Matrix" },
          // A project fact with no project to scope it to is only a suggestion: nothing uses it until the owner keeps it.
          state,
        }, tx, delegated ? { excludePrivate: false, ...(chat?.project_id ? { projectId: chat.project_id } : {}) } : undefined);
        if (chat && result.created && result.item) {
          const notice = CanonicalChatMemoryRememberedPayloadSchema.parse({ chatId: chat.id, memoryId: result.item.id });
          await scoped.appendOutboxEvent(owner, chat.id, Number(chat.revision), "chat.memory.remembered", notice);
        }
        // For an out-of-scope duplicate, acknowledge the offer with the state this request would have stored.
        return { stored: true as const, created: result.created, state: result.item?.state === "forgotten" ? state : result.item?.state ?? state, item: result.item };
      } catch (error: unknown) {
        if (error instanceof MemoryNotStoredError && error.reason !== "chat_off" && error.reason !== "host_off") {
          const reason = error.reason;
          return { stored: false as const, reason, text: LEARNING_REFUSAL_TEXT[reason] };
        }
        throw error;
      }
    });
  }

  private async runChat(tx: Transaction<unknown>, owner: MemoryOwner, run: MemoryChatRef): Promise<RunChat> {
    const row = await sql<RunChat>`SELECT c.id, c.title, c.revision::text AS revision, c.memory_learning, c.collaboration, c.project_id FROM chats c
      WHERE ${chatOf(run)} AND c.owner_type = ${owner.type} AND c.owner_id = ${owner.ownerId}
      FOR SHARE OF c`.execute(tx);
    if (!row.rows[0]) throw new MemoryNotStoredError("shared_chat");
    return row.rows[0];
  }

  private async grounded(tx: Transaction<unknown>, owner: MemoryOwner, chatId: string, content: string): Promise<boolean> {
    const said = await sql<{ search_text: string }>`SELECT search_text FROM chat_messages
      WHERE chat_id = ${chatId} AND role = 'user' AND state = 'committed' AND rewound_by IS NULL
        AND (actor_id IS NULL OR actor_id = ${owner.ownerId})
      ORDER BY seq DESC LIMIT ${GROUNDING_MESSAGES}`.execute(tx);
    return said.rows.some((row) => groundedIn(content, row.search_text));
  }

  /**
   * The per-chat switch. It has its own revision, checked in the UPDATE, so a delayed write based on a superseded
   * state is refused instead of overwriting a later choice. It is not the chat's revision: flipping the switch must
   * never fail a pending send. Null when the chat is not the owner's.
   */
  async setChatLearning(owner: MemoryOwner, chatId: string, learning: "on" | "off", baseRevision: number): Promise<{ learning: "on" | "off"; revision: number } | null> {
    const owned = sql`id = ${chatId} AND owner_type = ${owner.type} AND owner_id = ${owner.ownerId}`;
    const row = await sql<{ memory_learning: "on" | "off"; revision: string }>`UPDATE chats
      SET memory_learning = ${learning}, memory_learning_revision = memory_learning_revision + 1
      WHERE ${owned} AND memory_learning_revision = ${baseRevision}
      RETURNING memory_learning, memory_learning_revision::text AS revision`.execute(this.db);
    if (row.rows[0]) return { learning: row.rows[0].memory_learning, revision: Number(row.rows[0].revision) };
    const current = await sql<{ revision: string }>`SELECT memory_learning_revision::text AS revision FROM chats WHERE ${owned}`.execute(this.db);
    if (!current.rows[0]) return null;
    throw new MemoryConflictError(Number(current.rows[0].revision));
  }

  /**
   * `memory_recall` for a chat run, scope-filtered for the run's chat as it is now: a chat that was private when its
   * run started may be shared, directly or through its project, by now. Read under the chat lock publication takes,
   * and a run given a private memory is marked in the same transaction (see `readMemoryForChatRun`). A grant whose
   * chat is gone gets no private memory.
   */
  async recallForRun(owner: MemoryOwner, run: MemoryChatRef, input: { query?: string; limit: number }): Promise<{ chatId?: string; items: MemoryItem[] }> {
    const q = input.query?.trim().slice(0, 200);
    const limit = Math.min(24, input.limit);
    const read = await readMemoryForChatRun(this.db, owner, run, (tx, chat) => this.memory.listForConsumer(owner, {
      excludePrivate: chat.excludePrivate, ...(chat.projectId ? { projectId: chat.projectId } : {}), ...(q ? { q } : {}),
    }, limit, tx));
    if (read) return { chatId: read.chatId, items: read.items };
    return { items: await this.memory.listForConsumer(owner, { excludePrivate: true, ...(q ? { q } : {}) }, limit) };
  }

  async chatLearning(owner: MemoryOwner, chatId: string): Promise<{ learning: "on" | "off"; shared: boolean; revision: number } | null> {
    const row = await sql<{ memory_learning: "on" | "off"; collaboration: unknown; revision: string }>`SELECT memory_learning, collaboration,
        memory_learning_revision::text AS revision FROM chats
      WHERE id = ${chatId} AND owner_type = ${owner.type} AND owner_id = ${owner.ownerId}`.execute(this.db);
    const chat = row.rows[0];
    if (!chat) return null;
    const shared = chat.collaboration !== null || await chatSharedThroughScope(this.db, owner, chatId);
    return { learning: chat.memory_learning, shared, revision: Number(chat.revision) };
  }
}
