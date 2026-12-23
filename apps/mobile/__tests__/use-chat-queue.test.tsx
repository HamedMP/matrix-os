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
import { mockChatGateway, refusal, type GatewayAnswer } from "./chat-queue-gateway";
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
const draftOf = (chat: OpenChat) => chat.result.current.composer.draft;
const labels = (chat: OpenChat) => chat.result.current.queue.messages.map((message) => message.label);
const paths = () => gateway.sent.map((request) => `${request.method} ${request.path}`);
const ids = () => gateway.sent.map((request) => request.body.clientRequestId);

/** The computer takes the message into its queue. */
function accept(body: Record<string, unknown>): GatewayAnswer {
  const queuedTurns = [...(gateway.detail.queuedTurns ?? [])];
  const turn = { ...queuedTurn(`n${queuedTurns.length}`, queuedTurns.length + 1, "x"), clientRequestId: body.clientRequestId as string, parts: body.parts as never };
  gateway.detail = chatDetail({ revision: 8, queuedTurns: [...queuedTurns, turn] });
  return { status: 201, body: { queuedTurn: turn, queueDepth: queuedTurns.length + 1 } };
}

/** An answer that comes when the test says so. */
function later() {
  let answer: (value: GatewayAnswer) => void = () => {};
  const promise = new Promise<GatewayAnswer>((resolve) => { answer = resolve; });
  return { script: () => promise, answer: (value: GatewayAnswer) => act(async () => { answer(value); await promise; }) };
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
  it("queues the message, and clears the composer only once the computer has it", async () => {
    const chat = await openChat(chatDetail());
    const answer = later();
    gateway.on("POST", "/queued-turns", answer.script);
    type(chat, " And a hotel ");
    expect(chat.result.current.queue.canSend).toBe(true);

    act(() => { chat.result.current.queue.send(); });
    await waitFor(() => expect(gateway.sent).toHaveLength(1));
    expect(chat.result.current.queue).toMatchObject({ isSending: true, canSend: false, canSteer: false });
    expect(draftOf(chat)).toBe(" And a hotel ");
    expect(gateway.sent[0]!.body).toMatchObject({ parts: [{ type: "text", text: "And a hotel" }], selection, ...turnModes });

    await answer.answer(accept(gateway.sent[0]!.body));
    await waitFor(() => expect(labels(chat)).toEqual(["And a hotel"]));
    expect(draftOf(chat)).toBe("");
    expect(chat.result.current.queue).toMatchObject({ isSending: false, notice: null });
  });

  it("sends once however fast the button is tapped", async () => {
    const chat = await openChat(chatDetail());
    gateway.on("POST", "/queued-turns", accept);
    type(chat, "And a hotel");

    act(() => { chat.result.current.queue.send(); chat.result.current.queue.send(); });
    await waitFor(() => expect(draftOf(chat)).toBe(""));

    expect(paths()).toEqual(["POST /queued-turns"]);
  });

  it("leaves what was typed meanwhile", async () => {
    const chat = await openChat(chatDetail());
    const answer = later();
    gateway.on("POST", "/queued-turns", answer.script);
    type(chat, "And a hotel");
    act(() => { chat.result.current.queue.send(); });
    await waitFor(() => expect(gateway.sent).toHaveLength(1));
    type(chat, "And a hotel\nThen trains");

    await answer.answer(accept(gateway.sent[0]!.body));

    await waitFor(() => expect(draftOf(chat)).toBe("Then trains"));
  });

  it("uses the composer's normal send when no run works", async () => {
    const chat = await openChat(chatDetail({ status: "completed" }));
    gateway.on("POST", "/turns", "no_answer");
    type(chat, "Again");

    act(() => { chat.result.current.queue.send(); });

    await waitFor(() => expect(chat.result.current.composer.optimisticMessages).toMatchObject([{ text: "Again", failed: true }]));
    expect(paths()).toEqual(["POST /turns"]);
  });

  it("sends the same request again after no answer, also once the run has ended", async () => {
    const chat = await openChat(chatDetail());
    gateway.on("POST", "/queued-turns", "no_answer");
    act(() => { chat.result.current.composer.addAttachments([photo]); });
    type(chat, "What is this?");
    act(() => { chat.result.current.queue.send(); });

    await waitFor(() => expect(chat.result.current.queue.notice).toBe(UNCONFIRMED));
    expect(draftOf(chat)).toBe("What is this?");
    expect(chat.result.current.composer.attachments).toEqual([photo]);

    await arrive(chatDetail({ status: "completed", revision: 9 }));
    const admitted = chatDetail({ revision: 10 });
    gateway.on("POST", "/turns", {
      status: 202, body: { record: admitted.record, message: admitted.messages[0], turn: admitted.turns[0], run: admitted.runs[0], admission: "accepted" },
    });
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
    type(chat, "And a hotel");
    act(() => { chat.result.current.queue.send(); });
    await waitFor(() => expect(chat.result.current.queue.notice).toBe(UNCONFIRMED));

    await arrive(chatDetail({ revision: 8, queuedTurns: [{ ...queuedTurn("two", 1, "And a hotel"), clientRequestId: ids()[0] as string }] }));

    await waitFor(() => expect(draftOf(chat)).toBe(""));
    expect(labels(chat)).toEqual(["And a hotel"]);
    expect(chat.result.current.queue.notice).toBeNull();
  });

  it("treats other words as another message", async () => {
    const chat = await openChat(chatDetail());
    gateway.on("POST", "/queued-turns", "no_answer", accept);
    type(chat, "And a hotel");
    act(() => { chat.result.current.queue.send(); });
    await waitFor(() => expect(chat.result.current.queue.notice).toBe(UNCONFIRMED));

    type(chat, "And a hostel");
    expect(chat.result.current.queue.notice).toBeNull();
    act(() => { chat.result.current.queue.send(); });
    await waitFor(() => expect(draftOf(chat)).toBe(""));

    expect(new Set(ids()).size).toBe(2);
  });

  it("keeps the message and says why when the queue is full", async () => {
    const full = Array.from({ length: 20 }, (_, index) => queuedTurn(`q${index}`, index + 1, `Message ${index}`));
    const chat = await openChat(chatDetail({ queuedTurns: full }));
    gateway.on("POST", "/queued-turns", refusal("chat_busy"));
    type(chat, "One more");
    act(() => { chat.result.current.queue.send(); });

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
    const answer = later();
    gateway.on("POST", "/queued-turns", answer.script);
    type(chat, "And a hotel");
    act(() => { chat.result.current.queue.send(); });
    await waitFor(() => expect(gateway.sent).toHaveLength(1));

    gateway.detail = chatDetail({ chatId: "chat_two" });
    chat.rerender({ chatId: "chat_two" });
    await waitFor(() => expect(chat.result.current.detail?.record.chat.id).toBe("chat_two"));
    type(chat, "Something else");
    expect(chat.result.current.queue).toMatchObject({ isSending: false, canSend: true });
    gateway.offline = true;
    await answer.answer("no_answer");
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
    const collaboration = { scopeId: "scope_1", role: "owner" };
    const chat = await openChat(detail);
    await act(async () => {
      queryClient.setQueryData(mobileQueryKeys.canonicalChatDetail("user_1", "alice:primary", "chat_one"), {
        ...detail, record: { chat: { ...detail.record.chat, collaboration } },
      });
    });
    type(chat, "Hello");
    await waitFor(() => expect(chat.result.current.queue.sendsDuringRun).toBe(false));

    expect(chat.result.current.queue).toMatchObject({ canSend: false, canSteer: false, steerable: false, sendsDuringRun: false, messages: [] });
  });
});

describe("Steer", () => {
  const steered = { body: { runId: "run_one", turnId: "cturn_one", message: steeredMessage("Only trains"), steering: "accepted" } };

  it("adds the message to the run and clears the composer", async () => {
    const chat = await openChat(chatDetail());
    gateway.on("POST", "/runs/run_one/steer", steered);
    expect(chat.result.current.queue).toMatchObject({ steerable: true, canSteer: false });
    type(chat, "Only trains");
    expect(chat.result.current.queue.canSteer).toBe(true);
    gateway.detail = chatDetail({ revision: 8, steered: [steeredMessage("Only trains")] });

    act(() => { chat.result.current.queue.steer(); });
    await waitFor(() => expect(draftOf(chat)).toBe(""));

    expect(gateway.sent[0]!.body).toMatchObject({ expectedTurnId: "cturn_one", parts: [{ type: "text", text: "Only trains" }] });
    expect(chat.result.current.detail?.messages.map((message) => message.id)).toEqual(["msg_first", "msg_steered"]);
  });

  it("is not there for an agent that takes nothing during a run", async () => {
    const chat = await openChat(chatDetail({ steering: "none", queuedTurns: [queuedTurn("two", 1, "A")] }));
    type(chat, "Only trains");

    expect(chat.result.current.queue).toMatchObject({ steerable: false, canSteer: false, canSend: true });
    act(() => { chat.result.current.queue.steer(); chat.result.current.queue.steerQueued("qturn_two"); });
    expect(gateway.sent).toEqual([]);
  });

  it("keeps the message when the run ended first, and Send then works", async () => {
    const chat = await openChat(chatDetail());
    gateway.on("POST", "/runs/run_one/steer", refusal("run_unavailable"));
    type(chat, "Only trains");
    gateway.detail = chatDetail({ status: "completed", revision: 9 });
    act(() => { chat.result.current.queue.steer(); });

    await waitFor(() => expect(chat.result.current.queue.notice).toBe("The agent finished before your message arrived. Tap Send to send it."));
    expect(draftOf(chat)).toBe("Only trains");
    expect(chat.result.current.queue).toMatchObject({ steerable: false, canSend: true });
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
});

describe("the queue", () => {
  const three = [queuedTurn("one", 1, "A"), queuedTurn("two", 2, "B"), queuedTurn("three", 3, "C")];

  it("follows changes from elsewhere and a message that starts its own run", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: three }));
    expect(labels(chat)).toEqual(["A", "B", "C"]);

    await arrive(chatDetail({ revision: 8, runId: "run_two", turnId: "cturn_two", turnRequestId: "req_one", queuedTurns: three.slice(1) }));

    await waitFor(() => expect(labels(chat)).toEqual(["B", "C"]));
  });

  it("shows a new order at once, and the computer's when it refuses", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: three }));
    const answer = later();
    gateway.on("PATCH", "/queued-turns/order", answer.script);

    act(() => { chat.result.current.queue.move("qturn_three", "up"); });
    expect(labels(chat)).toEqual(["A", "C", "B"]);
    expect(chat.result.current.queue.change).toEqual({ queuedTurnId: "qturn_three", action: "move" });
    await waitFor(() => expect(gateway.sent[0]?.body.queuedTurnIds).toEqual(["qturn_one", "qturn_three", "qturn_two"]));

    await answer.answer({ status: 400 });
    await waitFor(() => expect(labels(chat)).toEqual(["A", "B", "C"]));
    expect(chat.result.current.queue.listNotice).toBe("The order could not be saved. Try again.");
  });

  it("makes one change at a time", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: three }));
    const answer = later();
    gateway.on("DELETE", "/queued-turns/qturn_one", answer.script);

    act(() => { chat.result.current.queue.remove("qturn_one"); chat.result.current.queue.remove("qturn_two"); });
    await waitFor(() => expect(gateway.sent).toHaveLength(1));
    act(() => { chat.result.current.queue.remove("qturn_two"); });
    expect(labels(chat)).toEqual(["A", "B", "C"]);

    gateway.detail = chatDetail({ revision: 8, queuedTurns: three.slice(1) });
    await answer.answer({ body: { queuedTurnId: "qturn_one", queueDepth: 2, cancellation: "cancelled" } });
    await waitFor(() => expect(labels(chat)).toEqual(["B", "C"]));
    expect(chat.result.current.queue.change).toBeNull();
    expect(paths()).toEqual(["DELETE /queued-turns/qturn_one"]);
  });

  it("moves a queued message into the run, repeating the same request after no answer", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: three }));
    gateway.on("POST", "/runs/run_one/queued-turns/qturn_two/steer", "no_answer", {
      body: { runId: "run_one", turnId: "cturn_one", message: steeredMessage("B"), steering: "already_accepted" },
    });

    act(() => { chat.result.current.queue.steerQueued("qturn_two"); });
    await waitFor(() => expect(chat.result.current.queue.listNotice).toBe("Your computer didn't answer. Try again. It won't arrive twice."));
    gateway.detail = chatDetail({ revision: 9, queuedTurns: [three[0]!, { ...three[2]!, position: 2 }], steered: [steeredMessage("B")] });
    act(() => { chat.result.current.queue.steerQueued("qturn_two"); });

    await waitFor(() => expect(labels(chat)).toEqual(["A", "C"]));
    expect(new Set(ids()).size).toBe(1);
    expect(chat.result.current.queue.listNotice).toBeNull();
  });
});

describe("editing a queued message", () => {
  const waiting = [queuedTurn("one", 1, "Find a hotel")];

  it("puts its words in the composer, saves them, and brings the draft back", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: waiting }));
    type(chat, "Unsent");
    act(() => { chat.result.current.queue.startEdit("qturn_one"); });
    expect(chat.result.current.queue.editing).toMatchObject({ text: "Find a hotel", canSave: true, isSaving: false });
    expect(chat.result.current.queue).toMatchObject({ canSend: false, steerable: false });

    act(() => { chat.result.current.queue.editing!.setText("Find a hostel"); });
    const saved = queuedTurn("one", 1, "Find a hostel");
    gateway.on("PATCH", "/queued-turns/qturn_one", { body: { queuedTurn: saved } });
    gateway.detail = chatDetail({ revision: 8, queuedTurns: [saved] });
    act(() => { chat.result.current.queue.editing!.save(); });

    await waitFor(() => expect(chat.result.current.queue.editing).toBeNull());
    expect(labels(chat)).toEqual(["Find a hostel"]);
    expect(draftOf(chat)).toBe("Unsent");
  });

  it("asks nothing of the computer when nothing was changed, and cannot save nothing", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: waiting }));
    act(() => { chat.result.current.queue.startEdit("qturn_one"); });
    act(() => { chat.result.current.queue.editing!.setText("  "); });
    expect(chat.result.current.queue.editing!.canSave).toBe(false);
    act(() => { chat.result.current.queue.editing!.setText("Find a hotel"); });
    act(() => { chat.result.current.queue.editing!.save(); });

    expect(chat.result.current.queue.editing).toBeNull();
    expect(gateway.sent).toEqual([]);
  });

  it("stays open with its words when saving fails", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: waiting }));
    act(() => { chat.result.current.queue.startEdit("qturn_one"); });
    act(() => { chat.result.current.queue.editing!.setText("Find a hostel"); });
    gateway.on("PATCH", "/queued-turns/qturn_one", { status: 400 });
    act(() => { chat.result.current.queue.editing!.save(); });

    await waitFor(() => expect(chat.result.current.queue.editing!.notice).toBe("The message could not be saved. Try again."));
    expect(chat.result.current.queue.editing!.text).toBe("Find a hostel");
  });

  it("keeps changed words when the message starts meanwhile", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: waiting }));
    type(chat, "Unsent");
    act(() => { chat.result.current.queue.startEdit("qturn_one"); });
    act(() => { chat.result.current.queue.editing!.setText("Find a hostel"); });

    await arrive(chatDetail({ revision: 9, runId: "run_two", turnId: "cturn_two", turnRequestId: "req_one" }));

    await waitFor(() => expect(chat.result.current.queue.editing).toBeNull());
    expect(draftOf(chat)).toBe("Find a hostel\nUnsent");
    expect(chat.result.current.queue.notice).toBe("That message left the queue before you saved. Your words are here.");
  });

  it("just closes when the message starts with nothing changed", async () => {
    const chat = await openChat(chatDetail({ queuedTurns: waiting }));
    act(() => { chat.result.current.queue.startEdit("qturn_one"); });

    await arrive(chatDetail({ revision: 9, runId: "run_two", turnId: "cturn_two", turnRequestId: "req_one" }));

    await waitFor(() => expect(chat.result.current.queue.editing).toBeNull());
    expect(draftOf(chat)).toBe("");
  });
});

it("drops everything in progress when the account changes", async () => {
  const chat = await openChat(chatDetail());
  const answer = later();
  gateway.on("POST", "/queued-turns", answer.script);
  type(chat, "And a hotel");
  act(() => { chat.result.current.queue.send(); });
  await waitFor(() => expect(gateway.sent).toHaveLength(1));

  mockUserId = "user_2";
  chat.rerender({ chatId: "chat_one" });
  await waitFor(() => expect(chat.result.current.detail).not.toBeNull());
  type(chat, "And a hotel");
  gateway.offline = true;
  await answer.answer("no_answer");
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });

  expect(chat.result.current.queue).toMatchObject({ notice: null, isSending: false });
  expect(draftOf(chat)).toBe("And a hotel");
});
