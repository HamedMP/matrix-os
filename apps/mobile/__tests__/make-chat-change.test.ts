import { projectChatReadStateResponse, type CanonicalChatRecord } from "@matrix-os/contracts";

import { makeChatChange } from "@/lib/make-chat-change";
import type { ChatChange } from "@/lib/chat-changes";

import { projectChatMetadata } from "../../../packages/gateway/src/chat/metadata-wire";

const gatewayUrl = "https://app.matrix-os.com/vm/alice";
const at = "2026-10-08T09:00:00.000Z";

function record(chat: Partial<CanonicalChatRecord["chat"]> = {}, readState = {}): CanonicalChatRecord {
  return {
    chat: {
      id: "chat_one", ownerScope: { type: "personal", ownerId: "user_a" }, title: "Trip plan", titleVersion: 2,
      lifecycle: "active", attention: "none", revision: 3, messageCount: 4, createdAt: at, updatedAt: at, ...chat,
    },
    readState: { unread: true, markedUnread: false, version: 1, readThroughSeq: 0, latestIncomingSeq: 4, ...readState },
  };
}

/** A computer that holds one chat and refuses what the real gateway refuses. */
function computer(initial: CanonicalChatRecord) {
  const state = {
    record: initial,
    deleted: false,
    requests: [] as string[],
    /** Whose chat it is: an agent's id, null for the person's own, or the status the computer refuses to say it with. */
    agent: null as string | number | null,
  };
  // What the gateway leaves out of an answer when the request does not ask for it.
  let asked: { readState: "0" | "1"; metadata: "0" | "1" };
  const answer = (whole: unknown, status = 200, body = projectChatMetadata(projectChatReadStateResponse(whole, asked.readState), asked.metadata)) => ({
    ok: status < 300, status, headers: { get: () => null }, json: async () => body,
    clone: () => ({ text: async () => JSON.stringify(body) }),
  }) as unknown as Response;
  const refuse = (code: string, status = 409) => answer({ error: { code } }, status);
  const change = (chat: Partial<CanonicalChatRecord["chat"]>) => {
    state.record = { ...state.record, chat: { ...state.record.chat, ...chat, revision: state.record.chat.revision + 1 } };
    return answer(state.record);
  };
  jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    asked = {
      readState: url.searchParams.get("readStateVersion") === "1" ? "1" : "0",
      metadata: new Headers(init?.headers).get("X-Matrix-Chat-Metadata") === "1" ? "1" : "0",
    };
    const path = url.pathname.replace("/vm/alice/api/chats/chat_one", "") || "/";
    state.requests.push(`${method} ${path}`);
    if (path === "/bot") return typeof state.agent === "number" ? refuse("unavailable", state.agent) : answer({ agentId: state.agent });
    if (state.deleted) return method === "DELETE" ? answer({ chatId: "chat_one", deletedAt: at }) : refuse("chat_not_found", 404);
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, never> : {} as Record<string, never>;
    const { chat, readState } = state.record;
    if (method === "GET") return answer({ record: state.record });
    if (path === "/title") {
      if (body.expectedTitleVersion !== chat.titleVersion) return refuse("chat_conflict");
      return change({ title: body.title, titleVersion: chat.titleVersion! + 1 });
    }
    if (path === "/lifecycle") {
      if (body.baseRevision !== chat.revision) return refuse("chat_conflict");
      return change({ lifecycle: body.lifecycle });
    }
    if (path === "/read-state") {
      if (body.type === "mark_read" && body.baseVersion === readState!.version) {
        state.record = { ...state.record, readState: { ...readState!, unread: false, markedUnread: false, version: readState!.version + 1, readThroughSeq: body.throughSeq } };
      }
      return answer(state.record);
    }
    if (path === "/archived") {
      if (chat.lifecycle !== "archived" || Number(url.searchParams.get("baseRevision")) !== chat.revision) return refuse("chat_conflict");
      state.deleted = true;
      return answer({ chatId: "chat_one", deletedAt: at });
    }
    if (method === "DELETE") {
      state.deleted = true;
      return answer({ chatId: "chat_one", deletedAt: at });
    }
    return refuse("chat_conflict");
  });
  return state;
}

const make = (change: ChatChange) => makeChatChange("clerk-token", gatewayUrl, change);

beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

describe("archive and restore", () => {
  it("archives a chat that moved on elsewhere, once, at the revision it has now", async () => {
    const server = computer(record({ revision: 7 }));

    await expect(make({ type: "archive", record: record() })).resolves.toMatchObject({ chat: { lifecycle: "archived" } });
    expect(server.requests).toEqual(["GET /bot", "PATCH /lifecycle", "GET /", "PATCH /lifecycle"]);
  });

  it("is done when another device already archived the chat, and sends nothing more", async () => {
    const server = computer(record({ revision: 7, lifecycle: "archived" }));

    await expect(make({ type: "archive", record: record() })).resolves.toMatchObject({ chat: { revision: 7, lifecycle: "archived" } });
    expect(server.requests).toEqual(["GET /bot", "PATCH /lifecycle", "GET /"]);
  });

  it("restores the same way", async () => {
    computer(record({ revision: 9, lifecycle: "archived" }));

    await expect(make({ type: "restore", record: record({ revision: 4, lifecycle: "archived" }) }))
      .resolves.toMatchObject({ chat: { lifecycle: "active" } });
  });

  it("stops after one repeat of a chat that keeps changing", async () => {
    const server = computer(record({ revision: 7 }));
    const respond = global.fetch as jest.Mock;
    const real = respond.getMockImplementation()!;
    respond.mockImplementation(async (...args: Parameters<typeof fetch>) => {
      const answered = await real(...args);
      server.record = record({ revision: server.record.chat.revision + 1 });
      return answered;
    });

    await expect(make({ type: "archive", record: record() })).rejects.toMatchObject({ reason: "conflict" });
    expect(server.requests).toHaveLength(4);
  });

  it("says so when the chat was deleted elsewhere", async () => {
    computer(record()).deleted = true;

    await expect(make({ type: "archive", record: record() })).rejects.toMatchObject({ reason: "not_found" });
  });
});

describe("rename", () => {
  const rename = (seen: CanonicalChatRecord, title = "Lisbon") => make({ type: "rename", record: seen, title });
  // The lists are read without title versions.
  const listed = record({ titleVersion: undefined });

  it("renames at the version the chat has now, which the lists do not know", async () => {
    const server = computer(record({ revision: 8, titleVersion: 5 }));

    await expect(rename(listed)).resolves.toMatchObject({ chat: { title: "Lisbon", titleVersion: 6 } });
    expect(server.requests).toEqual(["GET /", "PATCH /title"]);
  });

  it("does not replace a name given on another device since; it hands that name back", async () => {
    const server = computer(record({ title: "Porto", titleVersion: 3 }));

    await expect(rename(listed)).rejects.toMatchObject({ reason: "conflict", current: { chat: { title: "Porto" } } });
    expect(server.requests).toEqual(["GET /"]);
    expect(server.record.chat.title).toBe("Porto");
  });

  it("notices a rename that lands between the read and the write", async () => {
    const server = computer(record());
    const respond = global.fetch as jest.Mock;
    const real = respond.getMockImplementation()!;
    respond.mockImplementationOnce(async (...args: Parameters<typeof fetch>) => {
      const answered = await real(...args);
      server.record = record({ title: "Porto", titleVersion: 3, revision: 4 });
      return answered;
    });

    await expect(rename(listed)).rejects.toMatchObject({ reason: "conflict", current: { chat: { title: "Porto" } } });
    expect(server.record.chat.title).toBe("Porto");
  });
});

describe("read marks", () => {
  const markRead = { type: "read", record: record(), request: { type: "mark_read", throughSeq: 4, baseVersion: 1 } } as const;

  it("repeats a mark the server let pass because its version was old", async () => {
    const server = computer(record({}, { version: 3 }));

    await expect(make(markRead)).resolves.toMatchObject({ readState: { unread: false } });
    expect(server.requests).toEqual(["PATCH /read-state", "PATCH /read-state"]);
  });

  it("sends one request when the first is taken", async () => {
    const server = computer(record());

    await make(markRead);

    expect(server.requests).toEqual(["PATCH /read-state"]);
  });
});

describe("delete", () => {
  it("is done when the chat was already deleted elsewhere", async () => {
    computer(record()).deleted = true;

    await expect(make({ type: "delete", record: record(), requestId: "req_delete_1" })).resolves.toBeUndefined();
  });

  it("does not delete an archived chat that another device restored; it hands the chat back", async () => {
    const server = computer(record({ revision: 6, lifecycle: "active" }));

    await expect(make({ type: "delete", record: record({ revision: 5, lifecycle: "archived" }), requestId: "req_delete_1" }))
      .rejects.toMatchObject({ reason: "conflict", current: { chat: { lifecycle: "active", revision: 6 } } });
    expect(server.deleted).toBe(false);
    expect(server.requests).toEqual(["GET /bot", "DELETE /archived", "GET /"]);
  });
});

// The computer keeps one chat for an agent. Once it is deleted, the agent never gets another.
describe("an agent's own chat", () => {
  const archived = { lifecycle: "archived" } as const;
  const change = {
    archive: { type: "archive", record: record() },
    delete: { type: "delete", record: record(), requestId: "req_delete_1" },
    "delete once archived": { type: "delete", record: record(archived), requestId: "req_delete_1" },
  } satisfies Record<string, ChatChange>;
  const cases = Object.entries(change);

  it.each(cases)("is refused before anything is sent: %s", async (_name, asked) => {
    const server = computer(asked.record);
    server.agent = "bot_custom01";

    await expect(make(asked)).rejects.toMatchObject({ reason: "agent" });
    expect(server.requests).toEqual(["GET /bot"]);
  });

  it.each(cases)("is not risked when the computer cannot say whose chat it is: %s", async (_name, asked) => {
    const server = computer(asked.record);
    server.agent = 503;

    await expect(make(asked)).rejects.toMatchObject({ reason: "unavailable" });
    expect(server.requests).toEqual(["GET /bot"]);
  });

  it("can still be restored", async () => {
    const server = computer(record(archived));
    server.agent = "bot_custom01";

    await expect(make({ type: "restore", record: record(archived) })).resolves.toMatchObject({ chat: { lifecycle: "active" } });
  });

  it("does not exist on a computer from before agents, where every chat can be deleted", async () => {
    const server = computer(record());
    server.agent = 404;

    await expect(make(change.delete)).resolves.toBeUndefined();
    expect(server.deleted).toBe(true);
  });
});
