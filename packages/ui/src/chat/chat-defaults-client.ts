/**
 * Owner-scoped Chat defaults SDK (WS-5, D61). swarm-stub: @matrix-os/client/chat from WS-2; moves with
 * `ws5-chat-client.ts`. The host transport keeps authentication, timeouts and status-only errors.
 */
import {
  ChatDefaultsProjectIdSchema, ChatDefaultsSchema, UpdateChatDefaultRequestSchema,
  type ChatDefaults, type ChatDefaultSelection,
} from "@matrix-os/contracts";
import type { Ws5ChatRequest } from "./ws5-chat-client.js";

export interface ChatDefaultsClient {
  /** The owner's record; an owner who has set nothing reads revision 0 and no defaults. */
  get(): Promise<ChatDefaults>;
  /** `null` clears. A stale `baseRevision` is refused with 409 and the current revision. */
  setNewChat(baseRevision: number, selection: ChatDefaultSelection | null): Promise<ChatDefaults>;
  setProject(projectId: string, baseRevision: number, selection: ChatDefaultSelection | null): Promise<ChatDefaults>;
}

/** One listener per mounted `useChatDefaults`; past the cap the oldest stops hearing about saves. */
const MAX_CHAT_DEFAULTS_LISTENERS = 256;
const chatDefaultsListeners = new Set<() => void>();

/**
 * Hears every successful defaults write made in this window or renderer, so mounted composers re-read the owner's
 * record (Settings saves through this client). Returns the unsubscribe.
 */
export function subscribeChatDefaultsChanges(listener: () => void): () => void {
  if (chatDefaultsListeners.size >= MAX_CHAT_DEFAULTS_LISTENERS) {
    const oldest = chatDefaultsListeners.values().next().value;
    if (oldest) chatDefaultsListeners.delete(oldest);
    console.warn("[chat] Chat defaults listener cap reached; the oldest listener was dropped");
  }
  chatDefaultsListeners.add(listener);
  return () => { chatDefaultsListeners.delete(listener); };
}

function notifyChatDefaultsChanged(): void {
  for (const listener of [...chatDefaultsListeners]) {
    try {
      listener();
    } catch (error: unknown) {
      console.warn("[chat] Chat defaults listener failed:", error instanceof Error ? error.name : "UnknownError");
    }
  }
}

export function createChatDefaultsClient(request: Ws5ChatRequest): ChatDefaultsClient {
  return {
    get: async () => ChatDefaultsSchema.parse(await request("/api/chat/defaults", "GET")),
    async setNewChat(baseRevision, selection) {
      const body = UpdateChatDefaultRequestSchema.parse({ baseRevision, selection });
      const saved = ChatDefaultsSchema.parse(await request("/api/chat/defaults/new-chat", "PUT", body));
      notifyChatDefaultsChanged();
      return saved;
    },
    async setProject(projectId, baseRevision, selection) {
      const id = encodeURIComponent(ChatDefaultsProjectIdSchema.parse(projectId));
      const body = UpdateChatDefaultRequestSchema.parse({ baseRevision, selection });
      const saved = ChatDefaultsSchema.parse(await request(`/api/chat/defaults/projects/${id}`, "PUT", body));
      notifyChatDefaultsChanged();
      return saved;
    },
  };
}
