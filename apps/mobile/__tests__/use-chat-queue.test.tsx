import type { ReactNode } from "react";
import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";

// Everything from the hooks down to the network request is real; only the
// network, the account, the computer and the event stream are replaced.
let mockUserId = "user_1";
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ getToken: async () => "clerk-token", userId: mockUserId, isLoaded: true, isSignedIn: true }),
}));
jest.mock("@/lib/canonical-chat-session-context", () => ({
  useCanonicalChatSession: () => ({ bindDraftChatId: jest.fn(), streamLive: true }),
}));
jest.mock("@/lib/storage", () => ({ HOSTED_GATEWAY_URL: "https://app.example.test" }));
jest.mock("@/lib/requests/computers", () => ({
  fetchActiveComputer: async () => ({ handle: "alice", runtimeSlot: "primary", gatewayPath: "/vm/alice" }),
  fetchComputers: jest.fn(),
}));
const mockShowToast = jest.fn();
jest.mock("@/lib/toast", () => ({ showToast: (...args: unknown[]) => mockShowToast(...args) }));
const mockUpload = jest.fn();
jest.mock("@/lib/requests/chat-attachments", () => ({
  uploadChatAttachment: (...args: unknown[]) => mockUpload(...args), removeChatAttachment: jest.fn(),
}));

import React from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { activeChatRun } from "@/components/chat/chat-screen-state";
import type { ComposerAttachment } from "@/lib/chat-attachments";
import { mobileQueryKeys } from "@/lib/requests";
import { useCanonicalChatDetail } from "@/lib/queries/use-canonical-chat-detail";
import { useChatComposer } from "@/lib/use-chat-composer";
import { useChatQueue } from "@/lib/use-chat-queue";

import { chatDetail, queuedTurn, selection, steeredMessage, turnModes } from "./chat-queue-fixtures";
import { admitted, mockChatGateway, refusal, type GatewayAnswer } from "./chat-queue-gateway";
import { catalogOf, engineInstance } from "./model-test-catalog";
import { disposeTestQueryClient } from "./query-test-cleanup";

const photo: ComposerAttachment = {
  id: `att_${"a".repeat(32)}`, uri: "file:///map.png", name: "map.png", mimeType: "image/png", kind: "image", sizeBytes: 3,
};
const catalog = catalogOf(engineInstance(selection.instanceId, "codex", "Codex", [[selection.model, "Sol"]]));
const UNCONFIRMED = "Your computer didn't answer. Send the message again. It won't arrive twice.";

let queryClient: QueryClient;
let gateway: ReturnType<typeof mockChatGateway>;

function useChat({ chatId }: { chatId: string }) {
  const { detail } = useCanonicalChatDetail(chatId);
  const composer = useChatComposer({
    scope: `${mockUserId}:alice:primary`, activeChatId: chatId, detail, selection, catalog, turnModes, projectId: null,
    disabled: !detail || activeChatRun(detail) !== undefined,
  });
  return { detail, composer, queue: useChatQueue({ chatId, detail, composer, selection, turnModes, disabled: !detail }) };
}

async function openChat(detail: CanonicalChatDetailResponse) {
  gateway = mockChatGateway(detail);
  const chat = renderHook(useChat, {
    initialProps: { chatId: "chat_one" },
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  });
  await waitFor(() => expect(chat.result.current.detail).not.toBeNull());
  return chat;
}
type OpenChat = Awaited<ReturnType<typeof openChat>>;

const type = (chat: OpenChat, text: string) => act(() => { chat.result.current.composer.setDraft(text); });
const send = (chat: OpenChat, text: string) => { type(chat, text); act(() => { chat.result.current.queue.send(); }); };
const draftOf = (chat: OpenChat) => chat.result.current.composer.draft;
const labels = (chat: OpenChat) => chat.result.current.queue.queued.messages.map((message) => message.label);
const paths = () => gateway.sent.map((request) => `${request.method} ${request.path}`);
const ids = () => gateway.sent.map((request) => request.body.clientRequestId);

/** The computer takes the message into its queue. */
function accept(body: Record<string, unknown>): GatewayAnswer {
  const queuedTurns = [...(gateway.detail.queuedTurns ?? [])];
  const turn = { ...queuedTurn(`n${queuedTurns.length}`, queuedTurns.length + 1, "x"), clientRequestId: body.clientRequestId as string, parts: body.parts as never };
  gateway.detail = chatDetail({ revision: 8, queuedTurns: [...queuedTurns, turn] });
  return { status: 201, body: { queuedTurn: turn, queueDepth: queuedTurns.length + 1 } };
}

/** Holds the answer to a change until the test gives it. */
function answerLater(method: string, path: string) {
  let answer: (value: GatewayAnswer) => void = () => {};
  const promise = new Promise<GatewayAnswer>((resolve) => { answer = resolve; });
  gateway.on(method, path, () => promise);
  return (value: GatewayAnswer) => act(async () => { answer(value); await promise; });
}

/** Another device or the agent changed the chat, and its event reached this phone. */
async function arrive(detail: CanonicalChatDetailResponse) {
  gateway.detail = detail;
  await act(async () => {
    queryClient.setQueryData(mobileQueryKeys.canonicalChatDetail(mockUserId, "alice:primary", detail.record.chat.id), detail);
  });
}

beforeEach(() => {
  mockUserId = "user_1";
  mockShowToast.mockReset();
  mockUpload.mockReset().mockResolvedValue({ path: "temporary/desktop-chat/map.png", created: true });
  jest.spyOn(console, "warn").mockImplementation(() => {});
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  cleanup();
  await disposeTestQueryClient(queryClient);
  jest.restoreAllMocks();
});

describe("Send while the agent works", () => {
  it("queues the message once however fast it is tapped, and clears the composer only once the computer has it", async () => {
    const chat = await openChat(chatDetail());
    const answer = answerLater("POST", "/queued-turns");
    type(chat, " And a hotel ");
    expect(chat.result.current.queue.canSend).toBe(true);

    act(() => { chat.result.current.queue.send(); chat.result.current.queue.send(); });
    await waitFor(() => expect(gateway.sent).toHaveLength(1));
    expect(chat.result.current.queue).toMatchObject({ sending: "queue", canSend: false, canSteer: false });
    expect(draftOf(chat)).toBe(" And a hotel ");
    expect(gateway.sent[0]!.body).toMatchObject({ baseRevision: 7, parts: [{ type: "text", text: "And a hotel" }], selection, ...turnModes });

    await answer(accept(gateway.sent[0]!.body));
    await waitFor(() => expect(labels(chat)).toEqual(["And a hotel"]));
    expect(draftOf(chat)).toBe("");
    expect(chat.result.current.queue).toMatchObject({ sending: null, notice: null });
    expect(paths()).toEqual(["POST /queued-turns"]);
  });

  it.each(["\nThen trains", "Then trains"])("leaves what was typed meanwhile (%j)", async (added) => {
    const chat = await openChat(chatDetail());
    const answer = answerLater("POST", "/queued-turns");
    send(chat, "And a hotel");
    await waitFor(() => expect(gateway.sent).toHaveLength(1));
    type(chat, `And a hotel${added}`);

    await answer(accept(gateway.sent[0]!.body));

    await waitFor(() => expect(draftOf(chat)).toBe("Then trains"));
  });

  it("does not take sent words back from an input that was typed in as they went out", async () => {
    const chat = await openChat(chatDetail());
    gateway.on("POST", "/queued-turns", accept);
    send(chat, "No");
    await waitFor(() => expect(draftOf(chat)).toBe(""));

    // The input had a key pressed before it was cleared, so it reports its old text with that key.
    type(chat, "Not");
    type(chat, "Noth");
    expect(draftOf(chat)).toBe("th");

    const now = Date.now();
    jest.spyOn(Date, "now").mockReturnValue(now + 5_000);
    type(chat, "");
    type(chat, "Notes");
    expect(draftOf(chat)).toBe("Notes");
  });

  it("sends the same request again after no answer, also once the run has ended", async () => {
    const chat = await openChat(chatDetail());
    gateway.on("POST", "/queued-turns", "no_answer");
    act(() => { chat.result.current.composer.addAttachments([photo]); });
    send(chat, "What is this?");

    await waitFor(() => expect(chat.result.current.queue.notice).toBe(UNCONFIRMED));
    expect(draftOf(chat)).toBe("What is this?");
    expect(chat.result.current.composer.attachments).toEqual([photo]);

    await arrive(chatDetail({ status: "completed", revision: 9 }));
    gateway.on("POST", "/turns", admitted(chatDetail({ revision: 10 })));
    act(() => { chat.result.current.queue.send(); });

    await waitFor(() => expect(draftOf(chat)).toBe(""));
    expect(chat.result.current.composer.attachments).toEqual([]);
    expect(paths()).toEqual(["POST /queued-turns", "POST /turns"]);
    expect(new Set(ids()).size).toBe(1);
    expect(gateway.sent[1]!.body.parts).toEqual(gateway.sent[0]!.body.parts);
  });

  it("clears the composer by itself when the message turns out to have arrived", async () => {
    const chat = await openChat(chatDetail());
    gateway.on("POST", "/queued-turns", "no_answer");
    send(chat, "And a hotel");
    await waitFor(() => expect(chat.result.current.queue.notice).toBe(UNCONFIRMED));

    await arrive(chatDetail({ revision: 8, queuedTurns: [{ ...queuedTurn("two", 1, "And a hotel"), clientRequestId: ids()[0] as string }] }));

    await waitFor(() => expect(draftOf(chat)).toBe(""));
    expect(labels(chat)).toEqual(["And a hotel"]);
    expect(chat.result.current.queue.notice).toBeNull();
  });

  it("treats other words as another message", async () => {
    const chat = await openChat(chatDetail());
    gateway.on("POST", "/queued-turns", "no_answer", accept);
    send(chat, "And a hotel");
    await waitFor(() => expect(chat.result.current.queue.notice).toBe(UNCONFIRMED));

    type(chat, "And a hostel");
    expect(chat.result.current.queue.notice).toBeNull();
    act(() => { chat.result.current.queue.send(); });
    await waitFor(() => expect(draftOf(chat)).toBe(""));

    expect(new Set(ids()).size).toBe(2);
  });

  it("keeps the message and says why when the queue is full, whoever filled it", async () => {
    const full = Array.from({ length: 20 }, (_, index) => queuedTurn(`q${index}`, index + 1, `Message ${index}`));
    const chat = await openChat(chatDetail());
    gateway.detail = chatDetail({ queuedTurns: full });
    gateway.on("POST", "/queued-turns", refusal("chat_busy"));
    send(chat, "One more");

    await waitFor(() => expect(chat.result.current.queue.notice).toBe(
      "The queue is full (20 messages). Delete one, or wait until the next one starts.",
    ));
    expect(draftOf(chat)).toBe("One more");
  });

  it("keeps the message when an attachment cannot be uploaded", async () => {
    const chat = await openChat(chatDetail());
    mockUpload.mockRejectedValue(new Error("offline"));
    act(() => { chat.result.current.composer.addAttachments([photo]); });
    act(() => { chat.result.current.queue.send(); });

    await waitFor(() => expect(chat.result.current.queue.notice).toBe("The message could not be queued. Try again."));
    expect(chat.result.current.composer.attachments).toEqual([photo]);
    expect(gateway.sent).toEqual([]);
  });

  it("answers in the chat it was sent from, not the one on screen", async () => {
    const chat = await openChat(chatDetail());
    const answer = answerLater("POST", "/queued-turns");
    send(chat, "And a hotel");
    await waitFor(() => expect(gateway.sent).toHaveLength(1));

    gateway.detail = chatDetail({ chatId: "chat_two" });
    chat.rerender({ chatId: "chat_two" });
    await waitFor(() => expect(chat.result.current.detail?.record.chat.id).toBe("chat_two"));
    type(chat, "Something else");
    expect(chat.result.current.queue).toMatchObject({ sending: null, canSend: true });
    gateway.offline = true;
    await answer("no_answer");
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });

    expect(draftOf(chat)).toBe("Something else");
    expect(chat.result.current.queue.notice).toBeNull();
    gateway.offline = false;
    gateway.detail = chatDetail();
    chat.rerender({ chatId: "chat_one" });
    await waitFor(() => expect(chat.result.current.queue.notice).toBe(UNCONFIRMED));
    expect(draftOf(chat)).toBe("And a hotel");
  });

  it("offers nothing during a run in a shared chat, where the computer takes none", async () => {
    const detail = chatDetail({ queuedTurns: [queuedTurn("two", 1, "A")] });
    const chat = await openChat(detail);
    const collaboration = { scopeId: "scope_1", role: "owner" };
    await arrive({ ...detail, record: { chat: { ...detail.record.chat, collaboration } } } as never);
    type(chat, "Hello");

    await waitFor(() => expect(chat.result.current.queue).toMatchObject({
      canSend: false, canSteer: false, steerable: false, sendsDuringRun: false, queued: { messages: [] },
    }));
  });
});

it("does not resend by itself what the agent may already have", async () => {
  const chat = await openChat(chatDetail());
  gateway.on("POST", "/runs/run_one/steer", "no_answer", refusal());
  gateway.on("POST", "/queued-turns", accept);
  type(chat, "Only trains");
  act(() => { chat.result.current.queue.steer(); });
  await waitFor(() => expect(chat.result.current.queue.notice).toBe(UNCONFIRMED));

  // Send repeats the steering request: a queued copy could be a second one.
  act(() => { chat.result.current.queue.send(); });
  await waitFor(() => expect(chat.result.current.queue.notice).toBe(
    "The agent may already have this message. Check its reply before you send it again.",
  ));
  expect(paths()).toEqual(["POST /runs/run_one/steer", "POST /runs/run_one/steer"]);
  expect(new Set(ids()).size).toBe(1);
  expect(draftOf(chat)).toBe("Only trains");

  // The person decided to send it all the same.
  act(() => { chat.result.current.queue.send(); });
  await waitFor(() => expect(draftOf(chat)).toBe(""));
  expect(paths().at(-1)).toBe("POST /queued-turns");
  expect(new Set(ids()).size).toBe(2);
});
describe("the queue", () => {
  const three = [queuedTurn("one", 1, "A"), queuedTurn("two", 2, "B"), queuedTurn("three", 3, "C")];
  const inOrder = (names: string[]) => names.map((id, index) => queuedTurn(id, index + 1, id));

  it("shows a new order at once, and the computer's when it refuses", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: three }));
    const answer = answerLater("PATCH", "/queued-turns/order");

    act(() => { chat.result.current.queue.queued.onMove("qturn_three", "up"); });
    expect(labels(chat)).toEqual(["A", "C", "B"]);
    expect(chat.result.current.queue.queued.change).toMatchObject({ queuedTurnId: "qturn_three", action: "move" });
    await waitFor(() => expect(gateway.sent[0]?.body.queuedTurnIds).toEqual(["qturn_one", "qturn_three", "qturn_two"]));

    await answer({ status: 400 });
    await waitFor(() => expect(labels(chat)).toEqual(["A", "B", "C"]));
    expect(chat.result.current.queue.queued.notice).toBe("The order could not be saved. Try again.");
  });

  it("makes one change at a time", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: three }));
    const answer = answerLater("DELETE", "/queued-turns/qturn_one");

    act(() => { chat.result.current.queue.queued.onDelete("qturn_one"); chat.result.current.queue.queued.onDelete("qturn_two"); });
    await waitFor(() => expect(gateway.sent).toHaveLength(1));
    act(() => { chat.result.current.queue.queued.onDelete("qturn_two"); });
    expect(labels(chat)).toEqual(["A", "B", "C"]);

    gateway.detail = chatDetail({ revision: 8, queuedTurns: three.slice(1) });
    await answer({ body: { queuedTurnId: "qturn_one", queueDepth: 2, cancellation: "cancelled" } });
    await waitFor(() => expect(labels(chat)).toEqual(["B", "C"]));
    expect(chat.result.current.queue.queued.change).toBeNull();
    expect(paths()).toEqual(["DELETE /queued-turns/qturn_one"]);
  });

  it("says that a message started before it could be deleted, since its row is gone", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: three }));
    gateway.on("DELETE", "/queued-turns/qturn_one", refusal());
    gateway.detail = chatDetail({ revision: 9, runId: "run_two", turnId: "cturn_two", turnRequestId: "req_one", queuedTurns: three.slice(1) });

    act(() => { chat.result.current.queue.queued.onDelete("qturn_one"); });

    await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith("This message has already started.", "error"));
    await waitFor(() => expect(labels(chat)).toEqual(["B", "C"]));
  });

  it("does not delete words from another device before they were seen", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: three }));
    gateway.detail = chatDetail({ revision: 9, queuedTurns: [queuedTurn("one", 1, "A by the sea"), ...three.slice(1)] });
    gateway.on("DELETE", "/queued-turns/qturn_one", refusal(), { body: { queuedTurnId: "qturn_one", queueDepth: 2, cancellation: "cancelled" } });

    act(() => { chat.result.current.queue.queued.onDelete("qturn_one"); });
    await waitFor(() => expect(chat.result.current.queue.queued.notice).toBe("This message changed on another device. Check it before you delete it."));
    expect(labels(chat)).toEqual(["A by the sea", "B", "C"]);
    expect(gateway.sent).toHaveLength(1);

    gateway.detail = chatDetail({ revision: 10, queuedTurns: three.slice(1) });
    act(() => { chat.result.current.queue.queued.onDelete("qturn_one"); });
    await waitFor(() => expect(labels(chat)).toEqual(["B", "C"]));
    expect(gateway.sent[1]!.body.baseRevision).toBe(9);
  });

  it.each([
    ["keeps an order made on another device", ["one", "two", "four", "three", "new"], ["two", "one", "four", "three", "new"], null],
    ["asks for nothing more when they already stand that way", ["two", "one", "three", "four"], null, null],
    ["asks for nothing more when one of them has started", ["two", "three", "four"], null, null],
    ["stops when they are no longer neighbours", ["one", "three", "two", "four"], null, "The order changed on another device. Check it and try again."],
  ])("trades two messages and %s", async (_label, theirs, sent, notice) => {
    const chat = await openChat(chatDetail({ queuedTurns: [...three, queuedTurn("four", 4, "D")] }));
    gateway.detail = chatDetail({ revision: 9, queuedTurns: inOrder(theirs) });
    gateway.on("PATCH", "/queued-turns/order", refusal(), ({ queuedTurnIds }) => {
      const queuedTurns = inOrder((queuedTurnIds as string[]).map((id) => id.slice("qturn_".length)));
      gateway.detail = chatDetail({ revision: 10, queuedTurns });
      return { body: { queuedTurns } };
    });

    act(() => { chat.result.current.queue.queued.onMove("qturn_one", "down"); });
    await waitFor(() => expect(chat.result.current.queue.queued.change).toBeNull());
    expect(labels(chat)).toEqual(sent ?? theirs);
    expect(gateway.sent).toHaveLength(sent ? 2 : 1);
    expect(chat.result.current.queue.queued.notice).toBe(notice);
  });

  it("keeps a newer order from another device when the answer to a move comes late", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: inOrder(["a", "b", "c", "d"]) }));
    const answer = answerLater("PATCH", "/queued-turns/order");
    act(() => { chat.result.current.queue.queued.onMove("qturn_a", "down"); });
    await waitFor(() => expect(gateway.sent).toHaveLength(1));
    await arrive(chatDetail({ revision: 9, queuedTurns: inOrder(["b", "a", "d", "c"]) }));
    gateway.offline = true;
    await answer({ body: { queuedTurns: inOrder(["b", "a", "c", "d"]) } });
    await waitFor(() => expect(chat.result.current.queue.queued.change).toBeNull());
    expect(labels(chat)).toEqual(["b", "a", "d", "c"]);

    act(() => { chat.result.current.queue.queued.onMove("qturn_b", "down"); });
    await waitFor(() => expect(gateway.sent[1]?.body.queuedTurnIds).toEqual(["qturn_a", "qturn_b", "qturn_d", "qturn_c"]));
  });

  it("moves a queued message into the run, repeating the same request after no answer", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: three }));
    gateway.on("POST", "/runs/run_one/queued-turns/qturn_two/steer", "no_answer", {
      body: { runId: "run_one", turnId: "cturn_one", message: steeredMessage("B"), steering: "already_accepted" },
    });

    act(() => { chat.result.current.queue.queued.onSteer("qturn_two"); });
    await waitFor(() => expect(chat.result.current.queue.queued.notice).toBe("Your computer didn't answer. Try again. It won't arrive twice."));
    gateway.detail = chatDetail({ revision: 9, queuedTurns: [three[0]!, { ...three[2]!, position: 2 }], steered: [steeredMessage("B")] });
    act(() => { chat.result.current.queue.queued.onSteer("qturn_two"); });

    await waitFor(() => expect(labels(chat)).toEqual(["A", "C"]));
    expect(chat.result.current.detail?.messages.map((message) => message.id)).toEqual(["msg_first", "msg_steered"]);
    expect(chat.result.current.queue.steeredId).toBe("msg_steered");
    expect(gateway.sent[1]!.body).toEqual({ clientRequestId: ids()[0], baseRevision: 7, expectedTurnId: "cturn_one" });
    expect(chat.result.current.queue.queued.notice).toBeNull();
  });
});

describe("editing a queued message", () => {
  const waiting = [queuedTurn("one", 1, "Find a hotel")];

  it("asks nothing of the computer when nothing was changed, and cannot save nothing", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: waiting }));
    act(() => { chat.result.current.queue.queued.onEdit("qturn_one"); });
    act(() => { chat.result.current.queue.editing!.setText("  "); });
    expect(chat.result.current.queue.editing!.canSave).toBe(false);
    act(() => { chat.result.current.queue.editing!.setText("Find a hotel"); });
    act(() => { chat.result.current.queue.editing!.onSave(); });

    expect(chat.result.current.queue.editing).toBeNull();
    expect(gateway.sent).toEqual([]);
  });

  it("replaces words that changed elsewhere only when asked again", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: waiting }));
    act(() => { chat.result.current.queue.queued.onEdit("qturn_one"); });
    act(() => { chat.result.current.queue.editing!.setText("Find a hostel"); });
    gateway.detail = chatDetail({ revision: 9, queuedTurns: [queuedTurn("one", 1, "Find a flat")] });
    gateway.on("PATCH", "/queued-turns/qturn_one", refusal(), { body: { queuedTurn: queuedTurn("one", 1, "Find a hostel") } });

    act(() => { chat.result.current.queue.editing!.onSave(); });
    const notice = "This message changed since you opened it. Save again to replace it.";
    await waitFor(() => expect(chat.result.current.queue.editing).toMatchObject({ text: "Find a hostel", notice }));
    expect(labels(chat)).toEqual(["Find a flat"]);
    expect(gateway.sent).toHaveLength(1);

    act(() => { chat.result.current.queue.editing!.onSave(); });
    await waitFor(() => expect(chat.result.current.queue.editing).toBeNull());
    expect(gateway.sent[1]!.body).toMatchObject({ baseRevision: 9, parts: [{ type: "text", text: "Find a hostel" }] });
  });

  it.each([
    ["keeps changed words", "Find a hostel", "Find a hostel\nUnsent", "That message left the queue before you saved. Your words are here."],
    ["just closes with nothing changed", "Find a hotel", "Unsent", null],
  ])("%s when the message starts meanwhile", async (_label, words, draft, notice) => {
    const chat = await openChat(chatDetail({ queuedTurns: waiting }));
    type(chat, "Unsent");
    act(() => { chat.result.current.queue.queued.onEdit("qturn_one"); });
    act(() => { chat.result.current.queue.editing!.setText(words); });

    await arrive(chatDetail({ revision: 9, runId: "run_two", turnId: "cturn_two", turnRequestId: "req_one" }));

    await waitFor(() => expect(chat.result.current.queue.editing).toBeNull());
    expect(draftOf(chat)).toBe(draft);
    expect(chat.result.current.queue.notice).toBe(notice);
  });
});

it("drops everything in progress when the account changes", async () => {
  const chat = await openChat(chatDetail());
  const answer = answerLater("POST", "/queued-turns");
  send(chat, "And a hotel");
  await waitFor(() => expect(gateway.sent).toHaveLength(1));

  mockUserId = "user_2";
  chat.rerender({ chatId: "chat_one" });
  await waitFor(() => expect(chat.result.current.detail).not.toBeNull());
  type(chat, "And a hotel");
  gateway.offline = true;
  await answer("no_answer");
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });

  expect(chat.result.current.queue).toMatchObject({ notice: null, sending: null });
  expect(draftOf(chat)).toBe("And a hotel");
});
