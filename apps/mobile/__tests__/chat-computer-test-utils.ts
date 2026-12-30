import { projectChatReadStateResponse, type CanonicalChatRecord } from "@matrix-os/contracts";

import { projectChatMetadata } from "../../../packages/gateway/src/chat/metadata-wire";

export const PROJECT = "proj_0f8fad5b-d9cb-469f-a165-70867728950e";

export function chatRecord(id: string, hour: number, extra: Partial<CanonicalChatRecord["chat"]> = {}): CanonicalChatRecord {
  const at = `2026-10-08T${String(hour).padStart(2, "0")}:00:00.000Z`;
  return {
    chat: {
      id, ownerScope: { type: "personal", ownerId: "user_a" }, title: id, titleVersion: 1, lifecycle: "active", attention: "none",
      revision: 1, messageCount: 2, createdAt: at, updatedAt: at, activityAt: at, ...extra,
    },
    projectId: PROJECT,
    readState: { unread: false, markedUnread: false, version: 1, readThroughSeq: 2, latestIncomingSeq: 2 },
  };
}

/** A computer that keeps chats, answers as the gateway does, and can be held up or broken. */
export function chatComputer() {
  const server = {
    chats: [chatRecord("chat_c", 18), chatRecord("chat_b", 12), chatRecord("chat_a", 9)],
    changes: [] as string[],
    /** The chats that belong to an agent, by the agent's id. */
    agents: {} as Record<string, string>,
    /** Answers every change with this status instead of making it; 0 gives no answer. */
    refuse: null as { status: number; code?: string } | null,
    /** Holds changes until it is resolved. */
    gate: null as Promise<void> | null,
    reads: 0,
  };
  // What the gateway leaves out of an answer when the request does not ask for it.
  let asked: { readState: "0" | "1"; metadata: "0" | "1" };
  const answer = (whole: unknown, status = 200, body = projectChatMetadata(projectChatReadStateResponse(whole, asked.readState), asked.metadata)) => ({
    ok: status < 300, status, headers: { get: () => null }, json: async () => body,
    clone: () => ({ text: async () => JSON.stringify(body) }),
  }) as unknown as Response;
  const replace = (id: string, change: (record: CanonicalChatRecord) => CanonicalChatRecord) => {
    server.chats = server.chats.map((record) => (record.chat.id === id ? change(record) : record));
    return answer(server.chats.find(({ chat }) => chat.id === id));
  };
  jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    asked = {
      readState: url.searchParams.get("readStateVersion") === "1" ? "1" : "0",
      metadata: new Headers(init?.headers).get("X-Matrix-Chat-Metadata") === "1" ? "1" : "0",
    };
    const [id, action] = url.pathname.split("/").slice(5);
    const method = init?.method ?? "GET";
    if (method === "GET" && (!id || id === "search")) {
      server.reads += 1;
      const lifecycle = url.searchParams.get("lifecycle");
      return answer({ items: server.chats.filter(({ chat }) => chat.lifecycle === lifecycle) });
    }
    if (method === "GET" && action === "bot") return answer({ agentId: server.agents[id!] ?? null });
    const record = server.chats.find(({ chat }) => chat.id === id);
    if (method === "GET") return record ? answer({ record }) : answer({ error: { code: "chat_not_found" } }, 404);
    server.changes.push(`${method} ${action ?? ""} ${id}`);
    await server.gate;
    if (server.refuse?.status === 0) throw new TypeError("Network request failed");
    if (server.refuse) return answer({ error: { code: server.refuse.code } }, server.refuse.status);
    if (method === "DELETE") {
      server.chats = server.chats.filter(({ chat }) => chat.id !== id);
      return answer({ chatId: id, deletedAt: "2026-10-09T09:00:00.000Z" });
    }
    if (!record) return answer({ error: { code: "chat_not_found" } }, 404);
    const body = JSON.parse(String(init?.body)) as Record<string, never>;
    const revision = record.chat.revision + 1;
    if (action === "user-state") {
      return replace(id!, (chat) => ({ ...chat, chat: { ...chat.chat, userState: { readThroughSeq: 0, muted: false, pinned: body.pinned } } }));
    }
    if (action === "read-state") {
      return replace(id!, (chat) => ({ ...chat, readState: { ...chat.readState!, unread: true, markedUnread: true, version: 2 } }));
    }
    if (action === "title") return replace(id!, (chat) => ({ ...chat, chat: { ...chat.chat, title: body.title, titleVersion: 2, revision } }));
    return replace(id!, (chat) => ({ ...chat, chat: { ...chat.chat, lifecycle: body.lifecycle, revision } }));
  });
  return server;
}
