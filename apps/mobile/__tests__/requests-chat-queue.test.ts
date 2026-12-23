import { projectChatMessageResponse } from "@matrix-os/contracts";

import { deleteQueuedTurn, queueChatTurn, steerChatRun, SteerNotDeliveredError } from "@/lib/requests/chat-queue";

import { queuedTurn, selection, steeredMessage, turnModes } from "./chat-queue-fixtures";

// Every path and body goes through `chat-queue-delivery.test.ts`. Here is what
// that one cannot see: headers, versions, and what never leaves the phone.
const chat = ["clerk-token", "https://app.matrix-os.com/vm/alice"] as const;
const message = { clientRequestId: "req_two", baseRevision: 7, parts: [{ type: "text" as const, text: "And a hotel" }], selection, ...turnModes };
const steering = { clientRequestId: "req_steer", expectedTurnId: "cturn_one", parts: [{ type: "text" as const, text: "Only trains" }] };
const steer = () => steerChatRun(...chat, "chat_one", "run_one", steering);

function respond(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body,
    clone: () => ({ text: async () => JSON.stringify(body), json: async () => body }),
  } as unknown as Response;
}

let fetchMock: jest.SpyInstance;
beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  fetchMock = jest.spyOn(global, "fetch");
});

it("sends as the person, with a time limit", async () => {
  fetchMock.mockResolvedValue(respond({ queuedTurn: queuedTurn("two", 1, "And a hotel"), queueDepth: 1 }, 201));

  await queueChatTurn(...chat, "chat_one", message);

  expect(fetchMock).toHaveBeenCalledWith("https://app.matrix-os.com/vm/alice/api/chats/chat_one/queued-turns", expect.objectContaining({
    headers: expect.objectContaining({ Authorization: "Bearer clerk-token", "Content-Type": "application/json" }), signal: expect.any(AbortSignal),
  }));
});

it.each([
  ["a chat id that is a path", () => queueChatTurn(...chat, "../settings", message)],
  ["an empty message", () => queueChatTurn(...chat, "chat_one", { ...message, parts: [] })],
  ["an id that is not a queued message's", () => deleteQueuedTurn(...chat, "chat_one", "order", { clientRequestId: "req_x", baseRevision: 9 })],
  ["a reference the run cannot take", () => steerChatRun(...chat, "chat_one", "run_one", {
    ...steering, parts: [{ type: "resource_reference", resource: { kind: "chat", id: "chat_two", label: "Budget" } }],
  })],
])("sends nothing for %s", async (_label, request) => {
  await expect(request()).rejects.toMatchObject({ status: 400 });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("reads a steered message back at the version the chat is read at", async () => {
  const answer = { runId: "run_one", turnId: "cturn_one", message: steeredMessage("Only trains"), steering: "accepted" };
  fetchMock.mockImplementation(async (url: string) => {
    const version = new URL(url).searchParams;
    return respond(projectChatMessageResponse(
      answer as never, version.get("messageVersion") as never, version.get("inputVersion") as never,
      version.get("commandPreviewVersion") as never, version.get("assistantTextVersion") as never,
      version.get("questionDescriptionVersion") as never, version.get("routineReceiptVersion") as never,
    ));
  });

  await expect(steer()).resolves.toEqual(answer);
  expect(new URL(fetchMock.mock.calls[0]![0] as string).searchParams.get("messageVersion")).toBe("2");
});

it("tells a message the agent did not get from one it may have", async () => {
  const unavailable = (safeMessage: string) => ({ error: { code: "run_unavailable", safeMessage, retryable: true } });
  fetchMock.mockResolvedValue(respond(unavailable("The Run could not be steered. Try again."), 503));
  await expect(steer()).rejects.toBeInstanceOf(SteerNotDeliveredError);

  // The first says the agent took it but the chat could not be saved. A proxy in between knows nothing about the agent.
  for (const body of [unavailable("The steering request is still resolving. Try again."), "upstream unavailable"]) {
    fetchMock.mockResolvedValue(respond(body, 503));
    await expect(steer()).rejects.not.toBeInstanceOf(SteerNotDeliveredError);
  }
});
