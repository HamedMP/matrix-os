import { projectChatMessageResponse, projectChatReadStateResponse } from "@matrix-os/contracts";
import { longClaudeQuestion } from "../../../tests/fixtures/long-claude-question";
import {
  cancelChatRun,
  chatActivityAt,
  chatExists,
  retryChatTurn,
  fetchChats,
  fetchChatDetail,
  fetchProjectChats,
  isChatUnread,
  searchChats,
  updateChatReadState,
} from "@/lib/requests/canonical-chat";

const gatewayUrl = "https://app.matrix-os.com/vm/alice";
const token = "clerk-token";
const at = "2026-10-08T09:00:00.000Z";
const cursor = "chatcur_eyJ2ZXJzaW9uIjoyfQ";
const projectId = "proj_0f8fad5b-d9cb-469f-a165-70867728950e";

function chatRecord(id: string, extra: Record<string, unknown> = {}, chatExtra: Record<string, unknown> = {}) {
  return {
    chat: {
      id,
      ownerScope: { type: "personal", ownerId: "user_a" },
      title: "Trip plan",
      lifecycle: "active",
      attention: "none",
      revision: 3,
      messageCount: 4,
      createdAt: at,
      updatedAt: at,
      ...chatExtra,
    },
    ...extra,
  };
}

const run = {
  id: "run_one",
  chatId: "chat_one",
  turnId: "cturn_one",
  attempt: 1,
  driverKind: "codex",
  instanceId: "codex_fixture",
  selection: { instanceId: "codex_fixture", model: "gpt-5.6-sol" },
  interactionMode: "default",
  permissionMode: "supervised",
  status: "aborted",
  outcome: "aborted",
  startedAt: at,
  completedAt: at,
  historyBoundarySeq: 0,
  capabilitySnapshot: {
    revision: "catalog_fixture_1",
    rootChat: true,
    attachments: [],
    resources: [],
    tools: [],
    approvals: true,
    userInput: true,
    resume: true,
    cancellation: true,
    worktrees: "optional",
    interactionModes: ["default"],
    permissionModes: ["supervised"],
  },
  createdAt: at,
  updatedAt: at,
};

function respond(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: jest.fn().mockResolvedValue(body),
  } as unknown as Response;
}

function requestedUrl(fetchMock: jest.SpyInstance, call = 0): URL {
  return new URL(String(fetchMock.mock.calls[call]![0]));
}

describe("chat list requests", () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("reads the first page of every chat, asking for read state", async () => {
    const page = { items: [chatRecord("chat_one")], nextCursor: cursor };
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(respond(page));

    await expect(fetchChats(token, gatewayUrl)).resolves.toEqual(page);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.matrix-os.com/vm/alice/api/chats?lifecycle=active&limit=100&readStateVersion=1",
      expect.objectContaining({
        headers: { Authorization: "Bearer clerk-token" },
        signal: expect.any(AbortSignal),
      }),
    );
    expect(fetchMock.mock.calls[0]![1]!.method).toBeUndefined();
  });

  it("resolves a new bearer when a Chat request retries after a wake", async () => {
    jest.useFakeTimers();
    jest.spyOn(Math, "random").mockReturnValue(0);
    try {
      const expiresAt = Date.now() + 2_000;
      const getToken = jest.fn(async () => Date.now() < expiresAt ? "near-expiry" : "renewed");
      const page = { items: [chatRecord("chat_one")] };
      const waking = {
        status: 503,
        headers: { get: (name: string) => name === "retry-after" ? "3" : null },
        clone: () => ({ text: async () => JSON.stringify({ runtimeState: "waking" }) }),
      } as unknown as Response;
      const fetchMock = jest.spyOn(global, "fetch")
        .mockResolvedValueOnce(waking)
        .mockImplementation(async (_url, init) => {
          const bearer = (init?.headers as Record<string, string>).Authorization;
          return bearer === "Bearer renewed" ? respond(page) : respond({}, 401);
        });
      const pending = fetchChats(getToken, gatewayUrl).catch((error: unknown) => error);

      await jest.advanceTimersByTimeAsync(3_000);

      expect(await pending).toEqual(page);
      expect(getToken).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls.map(([, init]) => init?.headers)).toEqual([
        { Authorization: "Bearer near-expiry" },
        { Authorization: "Bearer renewed" },
      ]);
    } finally {
      jest.useRealTimers();
      jest.restoreAllMocks();
    }
  });

  it("continues from a cursor", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(respond({ items: [] }));

    await fetchChats(token, gatewayUrl, { cursor });

    const url = requestedUrl(fetchMock);
    expect(url.pathname).toBe("/vm/alice/api/chats");
    expect(Object.fromEntries(url.searchParams)).toEqual({ lifecycle: "active", limit: "100", readStateVersion: "1", cursor });
  });

  it("keeps what the server sends for a list row: preview, attention, read state and project", async () => {
    const record = chatRecord(
      "chat_one",
      {
        projectId,
        readState: { unread: true, markedUnread: false, version: 2, readThroughSeq: 3, latestIncomingSeq: 4 },
      },
      { attention: "approval_required", lastMessagePreview: "Shall I book it?" },
    );
    jest.spyOn(global, "fetch").mockResolvedValue(respond({ items: [record] }));

    const [parsed] = (await fetchChats(token, gatewayUrl)).items;

    expect(parsed!.chat.lastMessagePreview).toBe("Shall I book it?");
    expect(parsed!.chat.attention).toBe("approval_required");
    expect(parsed!.projectId).toBe(projectId);
    expect(parsed!.readState?.unread).toBe(true);
    expect(isChatUnread(parsed!)).toBe(true);
  });

  it("rejects a page that is not a chat list", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(respond({ items: [{ chat: { id: "chat_one" } }] }));

    await expect(fetchChats(token, gatewayUrl)).rejects.toThrow("Chats unavailable. Try again.");
  });

  it.each([400, 401, 503])("reports HTTP %s with the generic message only", async (status) => {
    const response = respond({ error: "postgres://internal detail" }, status);
    jest.spyOn(global, "fetch").mockResolvedValue(response);

    await expect(fetchChats(token, gatewayUrl)).rejects.toMatchObject({
      name: "AuthenticatedRequestError", status, message: "Chats unavailable. Try again.",
    });
    expect(response.json).not.toHaveBeenCalled();
  });

  it("keeps a network failure uncertain even if its raw error has a status property", async () => {
    jest.spyOn(global, "fetch").mockRejectedValue(Object.assign(new Error("private network details"), { status: 403 }));

    await expect(fetchChats(token, gatewayUrl)).rejects.toMatchObject({
      name: "AuthenticatedRequestError", status: undefined, message: "Chats unavailable. Try again.",
    });
  });

  it("does not send a cursor the server would reject", async () => {
    const fetchMock = jest.spyOn(global, "fetch");

    await expect(fetchChats(token, gatewayUrl, { cursor: "page 2" })).rejects.toThrow("Chats unavailable. Try again.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads one project's chats, a page at a time", async () => {
    const page = { items: [chatRecord("chat_one", { projectId })], nextCursor: cursor };
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(respond(page));

    await expect(fetchProjectChats(token, gatewayUrl, projectId)).resolves.toEqual(page);
    await fetchProjectChats(token, gatewayUrl, projectId, { cursor, limit: 25 });

    expect(Object.fromEntries(requestedUrl(fetchMock, 0).searchParams)).toEqual({
      lifecycle: "active",
      limit: "100",
      readStateVersion: "1",
      projectId,
    });
    expect(Object.fromEntries(requestedUrl(fetchMock, 1).searchParams)).toEqual({
      lifecycle: "active",
      limit: "25",
      readStateVersion: "1",
      projectId,
      cursor,
    });
    expect(fetchMock.mock.calls[0]![1]).toEqual(expect.objectContaining({
      headers: { Authorization: "Bearer clerk-token" },
      signal: expect.any(AbortSignal),
    }));
  });

  it.each([
    ["a project reference the server would reject", "../etc", undefined],
    ["a page size above the server's maximum", projectId, 101],
    ["a page size below one", projectId, 0],
  ])("does not ask for %s", async (_label, id, limit) => {
    const fetchMock = jest.spyOn(global, "fetch");

    await expect(fetchProjectChats(token, gatewayUrl, id, { limit })).rejects.toThrow("Chats unavailable. Try again.");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("chat list row helpers", () => {
  it("reads the activity time from whichever field this wire version carries it in", () => {
    // Without the metadata header the gateway puts the activity time in `updatedAt`.
    expect(chatActivityAt(chatRecord("chat_one") as never)).toBe(at);
    expect(chatActivityAt(chatRecord("chat_one", {}, { activityAt: "2026-10-08T12:00:00.000Z" }) as never))
      .toBe("2026-10-08T12:00:00.000Z");
  });

  it("treats a chat without read state as read", () => {
    expect(isChatUnread(chatRecord("chat_one") as never)).toBe(false);
    expect(isChatUnread(chatRecord("chat_one", {
      readState: { unread: false, markedUnread: false, version: 1, readThroughSeq: 4, latestIncomingSeq: 4 },
    }) as never)).toBe(false);
  });
});

describe("searchChats", () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("searches every chat by default", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(respond({ items: [chatRecord("chat_one")] }));

    await expect(searchChats(token, gatewayUrl, "  lisbon trip ")).resolves.toEqual([chatRecord("chat_one")]);

    const url = requestedUrl(fetchMock);
    expect(url.pathname).toBe("/vm/alice/api/chats/search");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      lifecycle: "active",
      query: "lisbon trip",
      limit: "50",
      readStateVersion: "1",
    });
    expect(fetchMock.mock.calls[0]![1]).toEqual(expect.objectContaining({
      headers: { Authorization: "Bearer clerk-token" },
      signal: expect.any(AbortSignal),
    }));
  });

  it("can narrow to chats outside any project, or to one project", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(respond({ items: [] }));

    await searchChats(token, gatewayUrl, "lisbon", { scope: "global", limit: 10 });
    await searchChats(token, gatewayUrl, "lisbon", { projectId });

    expect(Object.fromEntries(requestedUrl(fetchMock, 0).searchParams)).toEqual({
      lifecycle: "active",
      query: "lisbon",
      limit: "10",
      readStateVersion: "1",
      scope: "global",
    });
    expect(Object.fromEntries(requestedUrl(fetchMock, 1).searchParams)).toEqual({
      lifecycle: "active",
      query: "lisbon",
      limit: "50",
      readStateVersion: "1",
      projectId,
    });
  });

  it("shortens a query to what the server accepts", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(respond({ items: [] }));

    await searchChats(token, gatewayUrl, "a".repeat(300));

    expect(requestedUrl(fetchMock).searchParams.get("query")).toHaveLength(200);
  });

  it("answers an empty query with no results and no request", async () => {
    const fetchMock = jest.spyOn(global, "fetch");

    await expect(searchChats(token, gatewayUrl, "   ")).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses both a project and the outside-projects scope, which the server rejects together", async () => {
    const fetchMock = jest.spyOn(global, "fetch");

    await expect(searchChats(token, gatewayUrl, "lisbon", { scope: "global", projectId }))
      .rejects.toThrow("Search unavailable. Try again.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a failed request", respond({ error: "Invalid request" }, 400)],
    ["a malformed payload", respond({ results: [] })],
  ])("reports %s with the generic message only", async (_label, response) => {
    jest.spyOn(global, "fetch").mockResolvedValue(response);

    await expect(searchChats(token, gatewayUrl, "lisbon")).rejects.toThrow("Search unavailable. Try again.");
  });
});

describe("cancelChatRun", () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("posts the request id to the run's cancel route", async () => {
    const answer = { run, cancellation: "aborted" };
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(respond(answer));

    await expect(cancelChatRun(token, gatewayUrl, "chat_one", "run_one", "req_stop1")).resolves.toEqual(answer);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.matrix-os.com/vm/alice/api/chats/chat_one/runs/run_one/cancel",
      expect.objectContaining({
        method: "POST",
        headers: { Authorization: "Bearer clerk-token", "Content-Type": "application/json" },
        body: JSON.stringify({ clientRequestId: "req_stop1" }),
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("accepts the answer for a run that had already ended", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(respond({ run, cancellation: "already_terminal" }));

    await expect(cancelChatRun(token, gatewayUrl, "chat_one", "run_one", "req_stop1"))
      .resolves.toMatchObject({ cancellation: "already_terminal" });
  });

  it.each([
    ["chat", "chat one", "run_one", "req_stop1"],
    ["run", "chat_one", "../run", "req_stop1"],
    ["request", "chat_one", "run_one", "stop"],
  ])("does not call the server with an invalid %s id", async (_label, chatId, runId, requestId) => {
    const fetchMock = jest.spyOn(global, "fetch");

    await expect(cancelChatRun(token, gatewayUrl, chatId, runId, requestId))
      .rejects.toThrow("Could not stop the run. Try again.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a missing chat", respond({ error: { code: "chat_not_found", safeMessage: "Chat not found." } }, 404)],
    ["an unavailable service", respond({ error: { code: "service_unavailable" } }, 503)],
    ["a malformed payload", respond({ cancellation: "aborted" })],
  ])("reports %s with the generic message only", async (_label, response) => {
    jest.spyOn(global, "fetch").mockResolvedValue(response);

    await expect(cancelChatRun(token, gatewayUrl, "chat_one", "run_one", "req_stop1"))
      .rejects.toThrow("Could not stop the run. Try again.");
  });
});

describe("retryChatTurn", () => {
  const turn = {
    id: "cturn_one",
    chatId: "chat_one",
    clientRequestId: "req_first",
    baseMessageSeq: 3,
    inputMessageId: "msg_prompt",
    status: "accepted",
    createdAt: at,
    updatedAt: at,
  };
  const retried = { ...run, id: "run_two", attempt: 2, status: "accepted", outcome: undefined, completedAt: undefined };
  const answer = { record: chatRecord("chat_one"), turn, run: retried, admission: "accepted" };

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("asks the turn's runs route for another attempt at the chat's revision", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(respond(answer));

    await expect(retryChatTurn(token, gatewayUrl, "chat_one", "cturn_one", {
      clientRequestId: "req_retry1",
      baseRevision: 3,
    })).resolves.toMatchObject({ admission: "accepted", run: { id: "run_two", attempt: 2 } });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.matrix-os.com/vm/alice/api/chats/chat_one/turns/cturn_one/runs",
      expect.objectContaining({
        method: "POST",
        headers: { Authorization: "Bearer clerk-token", "Content-Type": "application/json" },
        body: JSON.stringify({ clientRequestId: "req_retry1", baseRevision: 3 }),
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("accepts the answer for a retry the computer had already taken", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(respond({ ...answer, admission: "already_accepted" }));

    await expect(retryChatTurn(token, gatewayUrl, "chat_one", "cturn_one", {
      clientRequestId: "req_retry1",
      baseRevision: 3,
    })).resolves.toMatchObject({ admission: "already_accepted" });
  });

  it.each([
    ["chat", "chat one", "cturn_one", "req_retry1", 3],
    ["turn", "chat_one", "../turn", "req_retry1", 3],
    ["request", "chat_one", "cturn_one", "retry", 3],
    ["revision", "chat_one", "cturn_one", "req_retry1", -1],
  ])("does not call the server with an invalid %s", async (_label, chatId, turnId, clientRequestId, baseRevision) => {
    const fetchMock = jest.spyOn(global, "fetch");

    await expect(retryChatTurn(token, gatewayUrl, chatId, turnId, { clientRequestId, baseRevision }))
      .rejects.toThrow("Could not retry. Try again.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a busy chat", respond({ error: { code: "chat_busy", safeMessage: "The previous Run is still active." } }, 409)],
    ["an unavailable service", respond({ error: { code: "service_unavailable" } }, 503)],
    ["a run for another chat", respond({ ...answer, run: { ...retried, chatId: "chat_two" } })],
  ])("reports %s with the generic message only", async (_label, response) => {
    jest.spyOn(global, "fetch").mockResolvedValue(response);

    await expect(retryChatTurn(token, gatewayUrl, "chat_one", "cturn_one", {
      clientRequestId: "req_retry1",
      baseRevision: 3,
    })).rejects.toThrow("Could not retry. Try again.");
  });
});


describe("complete question detail", () => {
  beforeEach(() => jest.restoreAllMocks());
  afterEach(() => jest.restoreAllMocks());

  it("requests and parses full question explanations through the gateway projection", async () => {
    const activity = {
      type: "input.requested" as const, id: "activity_question", chatId: "chat_one", runId: "run_one",
      requestId: "question", title: "Input needed", occurredAt: at,
      questions: [{ ...longClaudeQuestion, questionId: "q0", allowOther: true, secret: false }],
    };
    const detail = { record: chatRecord("chat_one"), messages: [], turns: [], runs: [], activities: [activity] };
    const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async (input) => {
      const query = new URL(String(input)).searchParams;
      return respond(projectChatMessageResponse(detail, "2", query.get("inputVersion") === "1" ? "1" : "0", "1", "1",
        query.get("questionDescriptionVersion") === "1" ? "1" : "0"));
    });

    const parsed = await fetchChatDetail(token, `${gatewayUrl}?runtime=primary`, "chat_one");

    expect(requestedUrl(fetchMock).searchParams.get("runtime")).toBe("primary");
    expect(parsed.activities).toEqual([activity]);
  });
});

describe("chatExists", () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it("asks the computer for the chat's latest message only", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(respond({}));

    await expect(chatExists(token, gatewayUrl, "chat_one", 5_000)).resolves.toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(new URL(String(url)).pathname).toBe("/vm/alice/api/chats/chat_one");
    expect(new URL(String(url)).searchParams.get("limit")).toBe("1");
    expect(init).toEqual(expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer clerk-token" }),
      signal: expect.any(AbortSignal),
    }));
  });

  it("reports a chat the computer does not have", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(
      respond({ error: { code: "chat_not_found", safeMessage: "Chat not found." } }, 404),
    );

    await expect(chatExists(token, gatewayUrl, "chat_one")).resolves.toBe(false);
  });

  it.each([
    ["an unavailable service", () => Promise.resolve(respond({ error: { code: "service_unavailable" } }, 503))],
    ["a dropped connection", () => Promise.reject(new TypeError("Network request failed"))],
  ])("fails without an answer on %s", async (_label, answer) => {
    jest.spyOn(global, "fetch").mockImplementation(answer);

    await expect(chatExists(token, gatewayUrl, "chat_one")).rejects.toThrow();
  });

  it("does not call the server with an invalid chat id", async () => {
    const fetchMock = jest.spyOn(global, "fetch");

    await expect(chatExists(token, gatewayUrl, "../chat")).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// The gateway leaves a chat's read state out unless the request asks for it.
function respondAsGateway(body: unknown) {
  return async (input: string | URL | Request) => {
    const asked = new URL(String(input)).searchParams.get("readStateVersion") === "1" ? "1" : "0";
    return respond(projectChatReadStateResponse(body, asked));
  };
}

describe("chat detail read state", () => {
  beforeEach(() => jest.restoreAllMocks());
  afterEach(() => jest.restoreAllMocks());

  it("asks for the chat's read state, which the chat screen acknowledges", async () => {
    const readState = { unread: true, markedUnread: false, version: 2, readThroughSeq: 1, latestIncomingSeq: 4 };
    const detail = { record: chatRecord("chat_one", { readState }), messages: [], turns: [], runs: [], activities: [] };
    jest.spyOn(global, "fetch").mockImplementation(respondAsGateway(detail));

    const parsed = await fetchChatDetail(token, gatewayUrl, "chat_one");

    expect(parsed.record.readState).toEqual(readState);
  });
});

describe("updateChatReadState", () => {
  const readState = { unread: false, markedUnread: false, version: 3, readThroughSeq: 4, latestIncomingSeq: 4 };

  it("gets back the read state it wrote", async () => {
    jest.spyOn(global, "fetch").mockImplementation(respondAsGateway(chatRecord("chat_one", { readState })));

    await expect(updateChatReadState(token, gatewayUrl, "chat_one", { type: "mark_read", throughSeq: 4, baseVersion: 2 }))
      .resolves.toMatchObject({ readState });
  });

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("patches the chat's read state and returns the chat as the server now has it", async () => {
    const answer = chatRecord("chat_one", { readState });
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(respond(answer));

    await expect(updateChatReadState(token, gatewayUrl, "chat_one", { type: "mark_read", throughSeq: 4, baseVersion: 2 }))
      .resolves.toMatchObject({ chat: { id: "chat_one" }, readState });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.matrix-os.com/vm/alice/api/chats/chat_one/read-state?readStateVersion=1",
      expect.objectContaining({
        method: "PATCH",
        headers: { Authorization: "Bearer clerk-token", "Content-Type": "application/json" },
        body: JSON.stringify({ type: "mark_read", throughSeq: 4, baseVersion: 2 }),
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("does not call the server with an invalid chat id or request", async () => {
    const fetchMock = jest.spyOn(global, "fetch");

    await expect(updateChatReadState(token, gatewayUrl, "../chat", { type: "mark_read", throughSeq: 4, baseVersion: 2 }))
      .rejects.toThrow("Could not update the chat.");
    await expect(updateChatReadState(token, gatewayUrl, "chat_one", { type: "mark_read", throughSeq: -1, baseVersion: 2 }))
      .rejects.toThrow("Could not update the chat.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports a refusal with the generic message only", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(respond({ error: { code: "read_state_conflict", safeMessage: "Stale." } }, 409));

    await expect(updateChatReadState(token, gatewayUrl, "chat_one", { type: "mark_read", throughSeq: 4, baseVersion: 2 }))
      .rejects.toThrow("Could not update the chat.");
  });
});
