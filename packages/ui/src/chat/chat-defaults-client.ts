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

export function createChatDefaultsClient(request: Ws5ChatRequest): ChatDefaultsClient {
  return {
    get: async () => ChatDefaultsSchema.parse(await request("/api/chat/defaults", "GET")),
    async setNewChat(baseRevision, selection) {
      const body = UpdateChatDefaultRequestSchema.parse({ baseRevision, selection });
      return ChatDefaultsSchema.parse(await request("/api/chat/defaults/new-chat", "PUT", body));
    },
    async setProject(projectId, baseRevision, selection) {
      const id = encodeURIComponent(ChatDefaultsProjectIdSchema.parse(projectId));
      const body = UpdateChatDefaultRequestSchema.parse({ baseRevision, selection });
      return ChatDefaultsSchema.parse(await request(`/api/chat/defaults/projects/${id}`, "PUT", body));
    },
  };
}
