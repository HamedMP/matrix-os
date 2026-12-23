import { projectChatMessageResponse } from "@matrix-os/contracts";

import {
  deleteQueuedTurn,
  queueChatTurn,
  reorderQueuedTurns,
  steerChatRun,
  SteerNotDeliveredError,
  steerQueuedTurn,
  updateQueuedTurn,
} from "@/lib/requests/chat-queue";

import { queuedTurn, selection, steeredMessage, turnModes } from "./chat-queue-fixtures";

const gatewayUrl = "https://app.matrix-os.com/vm/alice";
const token = "clerk-token";
const chatUrl = `${gatewayUrl}/api/chats/chat_one`;

function respond(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300, status, headers: { get: () => null },
    json: jest.fn().mockResolvedValue(body),
    clone: () => ({ text: async () => JSON.stringify(body), json: async () => body }),
  } as unknown as Response;
}

let fetchMock: jest.SpyInstance;

function sent(call = 0) {
  const [url, init] = fetchMock.mock.calls[call]! as [string, RequestInit];
  return { url: new URL(url), method: init.method, body: JSON.parse(String(init.body)) as unknown, init };
}

beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  fetchMock = jest.spyOn(global, "fetch");
});

describe("queueing a message", () => {
  const input = {
    clientRequestId: "req_two", baseRevision: 7, parts: [{ type: "text" as const, text: "And a hotel" }], selection, ...turnModes,
  };

  it("posts the message for the next turn and returns its place in the queue", async () => {
    const answer = { queuedTurn: queuedTurn("two", 1, "And a hotel"), queueDepth: 1 };
    fetchMock.mockResolvedValue(respond(answer, 201));

    await expect(queueChatTurn(token, gatewayUrl, "chat_one", input)).resolves.toEqual(answer);

    expect(sent()).toMatchObject({ method: "POST", body: input });
    expect(sent().url.toString()).toBe(`${chatUrl}/queued-turns`);
    expect(sent().init).toMatchObject({
      headers: { Authorization: "Bearer clerk-token", "Content-Type": "application/json" }, signal: expect.any(AbortSignal),
    });
  });

  it("keeps the status of a refusal, and says only the app's own words", async () => {
    fetchMock.mockResolvedValue(respond({ error: { code: "chat_conflict", safeMessage: "server words", retryable: true } }, 409));

    await expect(queueChatTurn(token, gatewayUrl, "chat_one", input)).rejects.toMatchObject({
      status: 409, message: "The message could not be queued. Try again.",
    });
  });

  it("sends nothing to an address the server would refuse", async () => {
    await expect(queueChatTurn(token, gatewayUrl, "../settings", input)).rejects.toThrow("could not be queued");
    await expect(queueChatTurn(token, gatewayUrl, "chat_one", { ...input, parts: [] })).rejects.toThrow("could not be queued");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("changing the queue", () => {
  it("saves new words for a queued message", async () => {
    const answer = { queuedTurn: queuedTurn("two", 1, "And a hotel by the sea") };
    fetchMock.mockResolvedValue(respond(answer));
    const input = { clientRequestId: "req_edit", baseRevision: 9, parts: [{ type: "text" as const, text: "And a hotel by the sea" }] };

    await expect(updateQueuedTurn(token, gatewayUrl, "chat_one", "qturn_two", input)).resolves.toEqual(answer);
    expect(sent()).toMatchObject({ method: "PATCH", body: input });
    expect(sent().url.pathname).toBe("/vm/alice/api/chats/chat_one/queued-turns/qturn_two");
  });

  it("saves a new order", async () => {
    const answer = { queuedTurns: [queuedTurn("three", 1, "B"), queuedTurn("two", 2, "A")] };
    fetchMock.mockResolvedValue(respond(answer));
    const input = { clientRequestId: "req_order", baseRevision: 9, queuedTurnIds: ["qturn_three", "qturn_two"] };

    await expect(reorderQueuedTurns(token, gatewayUrl, "chat_one", input)).resolves.toEqual(answer);
    expect(sent()).toMatchObject({ method: "PATCH", body: input });
    expect(sent().url.pathname).toBe("/vm/alice/api/chats/chat_one/queued-turns/order");
  });

  it("deletes a queued message, naming the revision in the body", async () => {
    const answer = { queuedTurnId: "qturn_two", queueDepth: 0, cancellation: "cancelled" };
    fetchMock.mockResolvedValue(respond(answer));
    const input = { clientRequestId: "req_delete", baseRevision: 9 };

    await expect(deleteQueuedTurn(token, gatewayUrl, "chat_one", "qturn_two", input)).resolves.toEqual(answer);
    expect(sent()).toMatchObject({ method: "DELETE", body: input });
    expect(sent().url.pathname).toBe("/vm/alice/api/chats/chat_one/queued-turns/qturn_two");
  });

  it("sends nothing for an id that is not a queued message's", async () => {
    await expect(deleteQueuedTurn(token, gatewayUrl, "chat_one", "order", { clientRequestId: "req_delete", baseRevision: 9 }))
      .rejects.toThrow("could not be deleted");
    await expect(updateQueuedTurn(token, gatewayUrl, "chat_one", "../x", {
      clientRequestId: "req_edit", baseRevision: 9, parts: [{ type: "text", text: "A" }],
    })).rejects.toThrow("could not be saved");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("steering the current run", () => {
  const input = { clientRequestId: "req_steer", expectedTurnId: "cturn_one", parts: [{ type: "text" as const, text: "Only trains" }] };

  it("sends the message into the run and reads it back at the version the chat is read at", async () => {
    const answer = { runId: "run_one", turnId: "cturn_one", message: steeredMessage("Only trains"), steering: "accepted" };
    fetchMock.mockImplementation(async (url: string) => {
      const version = new URL(url).searchParams;
      return respond(projectChatMessageResponse(
        answer as never, version.get("messageVersion") as never, version.get("inputVersion") as never,
        version.get("commandPreviewVersion") as never, version.get("assistantTextVersion") as never,
        version.get("questionDescriptionVersion") as never, version.get("routineReceiptVersion") as never,
      ));
    });

    await expect(steerChatRun(token, gatewayUrl, "chat_one", "run_one", input)).resolves.toEqual(answer);
    expect(sent()).toMatchObject({ method: "POST", body: input });
    expect(sent().url.pathname).toBe("/vm/alice/api/chats/chat_one/runs/run_one/steer");
    expect(sent().url.searchParams.get("messageVersion")).toBe("2");
  });

  it("steers a queued message", async () => {
    const answer = { runId: "run_one", turnId: "cturn_one", message: steeredMessage("A"), steering: "accepted" };
    fetchMock.mockResolvedValue(respond(answer));
    const queued = { clientRequestId: "req_steer", baseRevision: 9, expectedTurnId: "cturn_one" };

    await expect(steerQueuedTurn(token, gatewayUrl, "chat_one", "run_one", "qturn_two", queued)).resolves.toEqual(answer);
    expect(sent()).toMatchObject({ method: "POST", body: queued });
    expect(sent().url.pathname).toBe("/vm/alice/api/chats/chat_one/runs/run_one/queued-turns/qturn_two/steer");
  });

  it("tells a message the agent did not get from one it may have", async () => {
    fetchMock.mockResolvedValue(respond({ error: { code: "run_unavailable", safeMessage: "x", retryable: true, recoveryActions: ["retry"] } }, 503));
    await expect(steerChatRun(token, gatewayUrl, "chat_one", "run_one", input)).rejects.toBeInstanceOf(SteerNotDeliveredError);

    fetchMock.mockResolvedValue(respond({ error: { code: "run_unavailable", safeMessage: "x", retryable: false } }, 503));
    const unconfirmed = await steerChatRun(token, gatewayUrl, "chat_one", "run_one", input).catch((error: unknown) => error);
    expect(unconfirmed).not.toBeInstanceOf(SteerNotDeliveredError);
    expect(unconfirmed).toMatchObject({ status: 503 });

    // A gateway or proxy in between knows nothing about the agent.
    fetchMock.mockResolvedValue(respond("upstream unavailable", 503));
    await expect(steerChatRun(token, gatewayUrl, "chat_one", "run_one", input)).rejects.not.toBeInstanceOf(SteerNotDeliveredError);
  });

  it("does not send a reference the run cannot take", async () => {
    await expect(steerChatRun(token, gatewayUrl, "chat_one", "run_one", {
      ...input, parts: [{ type: "resource_reference", resource: { kind: "chat", id: "chat_two", label: "Budget" } }],
    })).rejects.toThrow("could not be added");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
