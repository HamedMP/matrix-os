import {
  ChatChangeError,
  deleteArchivedChat,
  deleteChat,
  fetchArchivedChats,
  fetchChatRecord,
  setChatLifecycle,
  setChatPinned,
  setChatRead,
  setChatTitle,
} from "@/lib/requests/chat-management";

const gatewayUrl = "https://app.matrix-os.com/vm/alice";
const token = "clerk-token";
const at = "2026-10-08T09:00:00.000Z";

const record = {
  chat: {
    id: "chat_one",
    ownerScope: { type: "personal", ownerId: "user_a" },
    title: "Trip plan",
    titleVersion: 2,
    lifecycle: "active",
    attention: "none",
    revision: 3,
    messageCount: 4,
    createdAt: at,
    updatedAt: at,
    activityAt: at,
  },
};
const deletion = { chatId: "chat_one", deletedAt: at };

function respond(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => body,
    clone: () => ({ text: async () => JSON.stringify(body) }),
  } as unknown as Response;
}

let fetchMock: jest.SpyInstance;
function sent(call = 0) {
  const [url, init] = fetchMock.mock.calls[call] as [string, RequestInit];
  return { url: new URL(url), init, body: init.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown };
}

beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(respond(record));
});

describe("chat change requests", () => {
  it.each([
    ["pin", () => setChatPinned(token, gatewayUrl, "chat_one", true), "/user-state", { pinned: true }],
    ["rename", () => setChatTitle(token, gatewayUrl, "chat_one", { title: "  Lisbon ", expectedTitleVersion: 2 }), "/title",
      { title: "Lisbon", expectedTitleVersion: 2 }],
    ["read mark", () => setChatRead(token, gatewayUrl, "chat_one", { type: "mark_unread" }), "/read-state", { type: "mark_unread" }],
    ["archive", () => setChatLifecycle(token, gatewayUrl, "chat_one", { lifecycle: "archived", baseRevision: 3 }), "/lifecycle",
      { lifecycle: "archived", baseRevision: 3 }],
  ])("sends a %s to its own route and resolves the chat the server answers with", async (_name, send, path, body) => {
    await expect(send()).resolves.toEqual(record);

    const request = sent();
    expect(request.url.pathname).toBe(`/vm/alice/api/chats/chat_one${path}`);
    expect(request.url.searchParams.get("readStateVersion")).toBe("1");
    expect(request.init.method).toBe("PATCH");
    expect(request.body).toEqual(body);
    // Without this header the gateway leaves out the title version, which the next rename needs.
    expect(request.init.headers).toMatchObject({
      Authorization: "Bearer clerk-token",
      "Content-Type": "application/json",
      "X-Matrix-Chat-Metadata": "1",
    });
    expect(request.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("deletes a chat under the caller's request id, so a repeat is answered as the same deletion", async () => {
    fetchMock.mockResolvedValue(respond(deletion));

    await expect(deleteChat(token, gatewayUrl, "chat_one", "req_delete_1")).resolves.toBeUndefined();

    const request = sent();
    expect(request.init.method).toBe("DELETE");
    expect(request.url.pathname).toBe("/vm/alice/api/chats/chat_one");
    expect(Object.fromEntries(request.url.searchParams)).toEqual({ clientRequestId: "req_delete_1" });
  });

  it("deletes an archived chat only at the revision the person saw", async () => {
    fetchMock.mockResolvedValue(respond(deletion));

    await deleteArchivedChat(token, gatewayUrl, "chat_one", { clientRequestId: "req_delete_1", baseRevision: 5 });

    const request = sent();
    expect(request.init.method).toBe("DELETE");
    expect(request.url.pathname).toBe("/vm/alice/api/chats/chat_one/archived");
    expect(Object.fromEntries(request.url.searchParams)).toEqual({ clientRequestId: "req_delete_1", baseRevision: "5" });
  });

  it("does not take a deletion of another chat for this one's", async () => {
    fetchMock.mockResolvedValue(respond({ ...deletion, chatId: "chat_two" }));

    await expect(deleteChat(token, gatewayUrl, "chat_one", "req_delete_1")).rejects.toMatchObject({ reason: "offline" });
  });

  it.each([
    [404, { error: { code: "chat_not_found" } }, "not_found"],
    [409, { error: { code: "chat_busy" } }, "busy"],
    [409, { error: { code: "chat_conflict" } }, "conflict"],
    [409, {}, "conflict"],
    [503, { error: { code: "service_unavailable" } }, "unavailable"],
    [500, {}, "unavailable"],
    [401, {}, "unavailable"],
  ])("reduces a %s answer to a reason, without the server's words", async (status, body, reason) => {
    fetchMock.mockResolvedValue(respond(body, status));

    const failure = await setChatLifecycle(token, gatewayUrl, "chat_one", { lifecycle: "archived", baseRevision: 3 })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ChatChangeError);
    expect(failure).toMatchObject({ reason });
    expect((failure as Error).message).not.toMatch(/chat_|service_/);
  });

  it("calls a request that got no answer offline", async () => {
    fetchMock.mockRejectedValue(new TypeError("Network request failed"));

    await expect(setChatPinned(token, gatewayUrl, "chat_one", true)).rejects.toMatchObject({ reason: "offline" });
  });

  it.each([
    ["a malformed chat id", () => setChatPinned(token, gatewayUrl, "../../bots/x", true)],
    ["an empty title", () => setChatTitle(token, gatewayUrl, "chat_one", { title: "   ", expectedTitleVersion: 0 })],
    ["a title past the server's limit", () => setChatTitle(token, gatewayUrl, "chat_one", { title: "a".repeat(161), expectedTitleVersion: 0 })],
    ["a malformed request id", () => deleteChat(token, gatewayUrl, "chat_one", "delete 1")],
    ["a negative revision", () => setChatLifecycle(token, gatewayUrl, "chat_one", { lifecycle: "archived", baseRevision: -1 })],
  ])("sends nothing for %s", async (_name, send) => {
    await expect(send()).rejects.toBeInstanceOf(ChatChangeError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("reading for a change", () => {
  it("reads one chat as it is now, without its messages", async () => {
    fetchMock.mockResolvedValue(respond({ record, messages: [], turns: [], runs: [], activities: [] }));

    await expect(fetchChatRecord(token, gatewayUrl, "chat_one")).resolves.toEqual(record);

    const request = sent();
    expect(request.url.pathname).toBe("/vm/alice/api/chats/chat_one");
    expect(request.url.searchParams.get("limit")).toBe("1");
    expect(request.url.searchParams.get("readStateVersion")).toBe("1");
    expect(request.init.headers).toMatchObject({ "X-Matrix-Chat-Metadata": "1" });
  });

  it("lists archived chats a page at a time", async () => {
    const page = { items: [{ chat: { ...record.chat, lifecycle: "archived", archivedAt: at } }], nextCursor: "chatcur_abc" };
    fetchMock.mockResolvedValue(respond(page));

    await expect(fetchArchivedChats(token, gatewayUrl, { cursor: "chatcur_first" })).resolves.toEqual(page);

    const request = sent();
    expect(request.url.pathname).toBe("/vm/alice/api/chats");
    expect(Object.fromEntries(request.url.searchParams)).toEqual({
      lifecycle: "archived", limit: "50", readStateVersion: "1", cursor: "chatcur_first",
    });
    // The date a chat was archived is part of the same metadata.
    expect(request.init.headers).toMatchObject({ "X-Matrix-Chat-Metadata": "1" });
  });

  it("searches archived chats only, with the text cut to what the server takes", async () => {
    fetchMock.mockResolvedValue(respond({ items: [] }));

    await expect(fetchArchivedChats(token, gatewayUrl, { query: `  ${"a".repeat(250)} ` })).resolves.toEqual({ items: [] });

    const request = sent();
    expect(request.url.pathname).toBe("/vm/alice/api/chats/search");
    expect(request.url.searchParams.get("lifecycle")).toBe("archived");
    expect(request.url.searchParams.get("query")).toBe("a".repeat(200));
  });
});
