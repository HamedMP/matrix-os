/**
 * WS-5 chat SDK (spec 2783 "SDK"): `chats.create` (R19), master chats, and the branching calls added by later layers.
 * swarm-stub: @matrix-os/client/chat from WS-2. This moves to `packages/client/src/chat/**` when WS-2 lands the
 * package; the host transport keeps authentication, timeouts and response negotiation, as the other UI clients do.
 */
import {
  CanonicalChatMemoryRememberedPayloadSchema, type CanonicalChatMemoryRememberedPayload,
  CanonicalChatDetailResponseSchema, CanonicalChatIdSchema, CanonicalChatRunIdSchema, CanonicalChatRecordSchema, CanonicalChatRequestIdSchema, CanonicalForkChatRequestSchema,
  CanonicalForkChatResponseSchema, type CanonicalForkChatRequest, type CanonicalForkChatResponse,
  CanonicalChatRewindStateSchema, CanonicalRewindChatRequestSchema, CanonicalRewindChatResponseSchema, CanonicalUndoRewindRequestSchema,
  CanonicalChatRewindIdSchema, type CanonicalChatRewind, type CanonicalRewindChatRequest, type CanonicalRewindChatResponse,
  CanonicalCreateSideChatRequestSchema, CanonicalSideChatSnapshotSchema, CanonicalSideChatTurnRequestSchema,
  type CanonicalCreateSideChatRequest, type CanonicalSideChatSnapshot, type CanonicalSideChatTurnRequest, ChatCreateRequestSchema, ChatMasterScopeSchema,
  MasterChatListResponseSchema, MasterChatResponseSchema, chatCreatePrefill, chatCreateTarget, chatCreateTitle,
  type CanonicalChatRecord, type ChatCreateRequest, type ChatMasterScope, type MasterChatResponse,
} from "@matrix-os/contracts";

import type { CanonicalChatEventConsumer } from "../canonical-chat-event-source.js";

/** Listen on the owner chat stream negotiated with eventVersion=2. Dispose on chat change or unmount. */
export function subscribeToChatMemoryRemembered(
  source: CanonicalChatEventConsumer,
  chatId: string,
  listener: (event: CanonicalChatMemoryRememberedPayload) => void,
): { dispose(): void } {
  const id = CanonicalChatIdSchema.parse(chatId);
  return source.subscribe((event) => {
    if (event.type !== "chat.changed" || event.eventType !== "chat.memory.remembered" || event.chatId !== id) return;
    const notice = CanonicalChatMemoryRememberedPayloadSchema.safeParse({ chatId: id, memoryId: event.memoryId });
    if (notice.success) listener(notice.data);
  });
}

/** Reads the validated confirmation identity from Web, Electron, or a JSON-body transport. */
export function ws5BusyRunId(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const candidate = error as { activeRunId?: unknown; cause?: { activeRunId?: unknown }; body?: { activeRunId?: unknown } };
  const id = CanonicalChatRunIdSchema.safeParse(candidate.activeRunId ?? candidate.cause?.activeRunId ?? candidate.body?.activeRunId);
  return id.success ? id.data : undefined;
}

export type Ws5ChatRequest = (path: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown) => Promise<unknown>;

export interface ChatCreateResult {
  record: CanonicalChatRecord;
  /** Text to place in the new chat's composer. Nothing is sent until the user presses Enter. */
  prefill: string | null;
  /** The computer and folder the caller asked for; the caller opens the chat there. */
  target: { cwd?: string; computerId?: string };
}

export interface Ws5ChatClient {
  /** R19 canonical entry point. `startTask`, `startWithContext` and `send` are thin wrappers. */
  create(input: ChatCreateRequest, clientRequestId?: string): Promise<ChatCreateResult>;
  startTask(input: Omit<ChatCreateRequest, "intent">): Promise<ChatCreateResult>;
  startWithContext(input: Omit<ChatCreateRequest, "intent">): Promise<ChatCreateResult>;
  ensureMaster(scope: ChatMasterScope): Promise<MasterChatResponse>;
  listMasters(): Promise<MasterChatResponse[]>;
  /** One Chat's record (title, fork provenance) through a bounded one-message detail read. */
  chatRecord(chatId: string): Promise<CanonicalChatRecord["chat"]>;
  /** WS-14 `resolveDefaultMatrixChat`: idempotent on the server. */
  resolveDefaultMatrixChat(): Promise<MasterChatResponse>;
  /** R1 fork from a reply into a new private chat. Advertises the `chats.fork` capability. */
  fork(chatId: string, input: CanonicalForkChatRequest): Promise<CanonicalForkChatResponse>;
  /** The chat's current revision, read just before a revision-checked write. */
  revision(chatId: string): Promise<number>;
  rewind(chatId: string, input: CanonicalRewindChatRequest): Promise<CanonicalRewindChatResponse>;
  undoRewind(chatId: string, rewindId: string, baseRevision: number): Promise<CanonicalRewindChatResponse>;
  /** The newest rewind whose Undo is still available, or null. */
  latestRewind(chatId: string): Promise<CanonicalChatRewind | null>;
  /** R16 "Remember this chat". Advertises the `chats.memoryLearning` capability. */
  memoryLearning(chatId: string): Promise<{ learning: "on" | "off"; shared: boolean; revision: number }>;
  /** `baseRevision` is the switch revision last read; a write based on a superseded state is refused (409). */
  setMemoryLearning(chatId: string, learning: "on" | "off", baseRevision: number): Promise<{ learning: "on" | "off"; revision: number }>;
  /** A5 `/btw` and "Fork side chat": the read-only side thread of a chat. */
  sideChat: {
    get(chatId: string): Promise<CanonicalSideChatSnapshot>;
    create(chatId: string, input?: CanonicalCreateSideChatRequest): Promise<CanonicalSideChatSnapshot>;
    ask(chatId: string, input: CanonicalSideChatTurnRequest): Promise<CanonicalSideChatSnapshot>;
  };
}

const chatPath = (chatId: string) => `/api/chats/${encodeURIComponent(CanonicalChatIdSchema.parse(chatId))}`;

function switchRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("Memory switch revision unavailable");
  return value;
}

function requestId(): string {
  return `req_${globalThis.crypto.randomUUID().replaceAll("-", "")}`;
}

export function createWs5ChatClient(request: Ws5ChatRequest): Ws5ChatClient {
  const create: Ws5ChatClient["create"] = async (inputValue, clientRequestId = requestId()) => {
    const input = ChatCreateRequestSchema.parse(inputValue);
    const record = CanonicalChatRecordSchema.parse(await request("/api/chats", "POST", {
      clientRequestId: CanonicalChatRequestIdSchema.parse(clientRequestId),
      title: chatCreateTitle(input),
      ...(input.projectId ? { projectId: input.projectId } : {}),
    }));
    return { record, prefill: chatCreatePrefill(input), target: chatCreateTarget(input) };
  };
  const ensureMaster: Ws5ChatClient["ensureMaster"] = async (scope) =>
    MasterChatResponseSchema.parse(await request("/api/chats/master", "POST", { scope: ChatMasterScopeSchema.parse(scope) }));
  return {
    create,
    startTask: (input) => create({ ...input, intent: "task" }),
    startWithContext: (input) => create({ ...input, intent: "context" }),
    ensureMaster,
    listMasters: async () => MasterChatListResponseSchema.parse(await request("/api/chats/master", "GET")).masters,
    chatRecord: async (chatId) => CanonicalChatDetailResponseSchema.parse(await request(`${chatPath(chatId)}?limit=1`, "GET")).record.chat,
    resolveDefaultMatrixChat: () => ensureMaster("global"),
    fork: async (chatId, input) => CanonicalForkChatResponseSchema.parse(
      await request(`${chatPath(chatId)}/fork`, "POST", CanonicalForkChatRequestSchema.parse(input))),
    async revision(chatId) {
      const detail = await request(`${chatPath(chatId)}?limit=1`, "GET") as { record?: { chat?: { revision?: unknown } } };
      const value = detail.record?.chat?.revision;
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("Chat revision unavailable");
      return value;
    },
    rewind: async (chatId, input) => CanonicalRewindChatResponseSchema.parse(
      await request(`${chatPath(chatId)}/rewind`, "POST", CanonicalRewindChatRequestSchema.parse(input))),
    undoRewind: async (chatId, rewindId, baseRevision) => CanonicalRewindChatResponseSchema.parse(await request(
      `${chatPath(chatId)}/rewinds/${encodeURIComponent(CanonicalChatRewindIdSchema.parse(rewindId))}/undo`, "POST",
      CanonicalUndoRewindRequestSchema.parse({ baseRevision }))),
    async memoryLearning(chatId) {
      const value = await request(`${chatPath(chatId)}/memory-learning`, "GET") as { learning?: unknown; shared?: unknown; revision?: unknown };
      return { learning: value.learning === "off" ? "off" : "on", shared: value.shared === true, revision: switchRevision(value.revision) };
    },
    async setMemoryLearning(chatId, learning, baseRevision) {
      const value = await request(`${chatPath(chatId)}/memory-learning`, "PATCH", { learning, baseRevision }) as { learning?: unknown; revision?: unknown };
      return { learning: value.learning === "off" ? "off" : "on", revision: switchRevision(value.revision) };
    },
    sideChat: {
      get: async (chatId) => CanonicalSideChatSnapshotSchema.parse(await request(`${chatPath(chatId)}/side-chat`, "GET")),
      create: async (chatId, input = {}) => CanonicalSideChatSnapshotSchema.parse(
        await request(`${chatPath(chatId)}/side-chat`, "POST", CanonicalCreateSideChatRequestSchema.parse(input))),
      ask: async (chatId, input) => CanonicalSideChatSnapshotSchema.parse(
        await request(`${chatPath(chatId)}/side-chat/turns`, "POST", CanonicalSideChatTurnRequestSchema.parse(input))),
    },
    latestRewind: async (chatId) => CanonicalChatRewindStateSchema.parse(await request(`${chatPath(chatId)}/rewinds/latest`, "GET")).latest,
  };
}
