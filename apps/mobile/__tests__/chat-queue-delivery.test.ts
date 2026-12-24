import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";

import {
  deleteQueuedMessage, editQueuedMessage, moveQueuedMessage, queueMessage, steerMessage, steerQueuedMessage, type QueuedChat,
} from "@/lib/chat-queue-delivery";

import { at, chatDetail, queuedTurn, selection, steeredMessage, turnModes } from "./chat-queue-fixtures";
import { admitted, mockChatGateway, refusal } from "./chat-queue-gateway";

const text = (value: string) => [{ type: "text" as const, text: value }];
const message = { clientRequestId: "req_two", parts: text("And a hotel"), selection, ...turnModes };
const target = { runId: "run_one", turnId: "cturn_one" };
const evidence = { target, parts: text("Only trains"), afterSeq: 1 };
const queued = { status: 201, body: { queuedTurn: queuedTurn("two", 1, "And a hotel"), queueDepth: 1 } };

let held: CanonicalChatDetailResponse;
let gateway: ReturnType<typeof mockChatGateway>;

/** A phone showing `shown` while the computer has `stored`. */
function openChat(shown: CanonicalChatDetailResponse, stored = shown): QueuedChat {
  held = shown;
  gateway = mockChatGateway(stored);
  return {
    chatId: "chat_one", token: "clerk-token", gatewayUrl: "https://app.matrix-os.com/vm/alice",
    current: () => held,
    show: (change) => { held = change(held); },
    received: (detail) => { held = detail; },
  };
}

const paths = () => gateway.sent.map((request) => `${request.method} ${request.path}`);

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

/** Runs `work` to its end, letting the pauses between tries pass. */
async function settle<T>(work: Promise<T>): Promise<T | { failure: string }> {
  const outcome = work.catch((error: { failure?: string }) => {
    if (!error.failure) throw error;
    return { failure: error.failure };
  });
  await jest.advanceTimersByTimeAsync(30_000);
  return outcome;
}

describe("sending while a run works", () => {
  it.each([
    ["sends it as a normal message when the run has just ended", "running", "completed", ["POST /queued-turns", "POST /turns"]],
    ["queues it when another message started first", "completed", "running", ["POST /turns", "POST /queued-turns"]],
  ])("%s, under the same id", async (_label, shown, stored, sent) => {
    const chat = openChat(chatDetail({ status: shown }), chatDetail({ status: stored, revision: 9 }));
    const busy = refusal("chat_busy");
    gateway.on("POST", "/queued-turns", stored === "running" ? queued : busy);
    gateway.on("POST", "/turns", stored === "running" ? busy : admitted(chatDetail({ revision: 10, turnRequestId: "req_two" })));

    expect(await settle(queueMessage(chat, message))).toBeUndefined();
    expect(paths()).toEqual(sent);
    expect(gateway.sent[1]!.body).toMatchObject({ clientRequestId: "req_two", baseRevision: 9 });
  });

  it.each([["no answer", "no_answer" as const], ["408", { status: 408 }], ["503", { status: 503 }]])(
    "after %s, reads the chat to see whether the message arrived", async (_label, answer) => {
      const chat = openChat(chatDetail(), chatDetail({ queuedTurns: [queuedTurn("two", 1, "And a hotel")] }));
      gateway.on("POST", "/queued-turns", answer);

      expect(await settle(queueMessage(chat, message))).toBeUndefined();
      expect(paths()).toEqual(["POST /queued-turns"]);
    },
  );

  it("does not queue again a message that already started its own run", async () => {
    // The answer was lost; by the time it is sent again the queue has moved on and that run has ended too.
    const chat = openChat(chatDetail({ status: "completed" }), chatDetail({ status: "completed", turnRequestId: "req_two" }));
    gateway.on("POST", "/turns", refusal());

    expect(await settle(queueMessage(chat, message))).toBeUndefined();
    expect(paths()).toEqual(["POST /turns"]);
  });

  it("gives up when the computer keeps refusing", async () => {
    const chat = openChat(chatDetail());
    gateway.on("POST", "/queued-turns", refusal());

    expect(await settle(queueMessage(chat, message))).toEqual({ failure: "refused" });
    expect(gateway.sent.length).toBeLessThanOrEqual(4);
    expect(new Set(gateway.sent.map((request) => request.body.clientRequestId))).toEqual(new Set(["req_two"]));
  });
});

describe("steering", () => {
  const steer = (chat: QueuedChat) => settle(steerMessage(chat, { clientRequestId: "req_steer", evidence, repeated: false }));

  it.each([
    ["the run has ended", chatDetail({ status: "completed" }), "run_ended"],
    ["the next turn is running", chatDetail({ runId: "run_two", turnId: "cturn_two" }), "run_ended"],
    ["the run does not take it", chatDetail(), "not_steerable"],
  ])("does not send it anywhere else when %s", async (_label, stored, failure) => {
    const chat = openChat(chatDetail(), stored);
    gateway.on("POST", "/runs/run_one/steer", refusal("run_unavailable"));

    expect(await steer(chat)).toEqual({ failure });
    expect(gateway.sent).toHaveLength(1);
  });

  it("knows from the chat that a message arrived although its answer was lost", async () => {
    const chat = openChat(chatDetail(), chatDetail({ steered: [steeredMessage("Only trains")] }));
    gateway.on("POST", "/runs/run_one/steer", "no_answer");

    expect(await steer(chat)).toBeUndefined();
  });

  it("says so when the computer knows the agent did not get it", async () => {
    const chat = openChat(chatDetail());
    gateway.on("POST", "/runs/run_one/steer", { status: 503, body: { error: { safeMessage: "The Run could not be steered. Try again." } } });

    expect(await steer(chat)).toEqual({ failure: "not_delivered" });
  });
});

describe("steering a queued message", () => {
  const steer = (chat: QueuedChat, repeated = false) => settle(steerQueuedMessage(chat, {
    clientRequestId: "req_steer", queuedTurnId: "qturn_two", target, repeated,
  }));
  const waiting = { queuedTurns: [queuedTurn("two", 1, "And a hotel")] };

  it("has nothing to report when the message left the queue meanwhile", async () => {
    const chat = openChat(chatDetail(waiting), chatDetail({ turnRequestId: "req_two" }));
    gateway.on("POST", "/runs/run_one/queued-turns/qturn_two/steer", refusal());

    expect(await steer(chat)).toBeUndefined();
  });

  it("keeps it in the queue when the run cannot take it, or may have", async () => {
    const chat = openChat(chatDetail(waiting));
    gateway.on("POST", "/runs/run_one/queued-turns/qturn_two/steer", refusal());

    expect(await steer(chat)).toEqual({ failure: "not_steerable" });
    expect(await steer(chat, true)).toEqual({ failure: "maybe_delivered" });
    expect(held.queuedTurns).toHaveLength(1);
  });
});

describe("changing the queue while the agent writes", () => {
  const two = [queuedTurn("one", 1, "A"), queuedTurn("two", 2, "B")];

  /** Every try finds the chat moved on, until `tries` have been refused. */
  function refuseUntil(tries: number, answer: { body: unknown }) {
    let refused = 0;
    return () => {
      if (refused >= tries) return answer;
      refused += 1;
      gateway.detail = { ...gateway.detail, record: { chat: { ...gateway.detail.record.chat, revision: 7 + refused } } };
      return refusal();
    };
  }

  it("tries an edit again at the revision the chat has reached", async () => {
    const chat = openChat(chatDetail({ queuedTurns: two }));
    gateway.on("PATCH", "/queued-turns/qturn_one", refuseUntil(3, { body: { queuedTurn: queuedTurn("one", 1, "New words") } }));

    expect(await settle(editQueuedMessage(chat, { clientRequestId: "req_edit", queuedTurnId: "qturn_one", original: "A", text: "New words" }))).toBeUndefined();

    expect(gateway.sent.map((request) => request.body.baseRevision)).toEqual([7, 8, 9, 10]);
    expect(new Set(gateway.sent.map((request) => request.body.clientRequestId)).size).toBe(1);
    expect(held.queuedTurns?.[0]?.parts).toEqual(text("New words"));
  });

  it("does not write over words that changed elsewhere between two tries", async () => {
    const chat = openChat(chatDetail({ queuedTurns: two }), chatDetail({ revision: 9, queuedTurns: [queuedTurn("one", 1, "Theirs"), two[1]!] }));
    gateway.on("PATCH", "/queued-turns/qturn_one", refusal());

    expect(await settle(editQueuedMessage(chat, { clientRequestId: "req_x", queuedTurnId: "qturn_one", original: "A", text: "Mine" }))).toEqual({ failure: "changed" });
    expect(gateway.sent).toHaveLength(1);
  });

  it("keeps an attachment that was added elsewhere between two tries", async () => {
    const photo = { type: "attachment_reference", attachmentId: "att_map", kind: "image", label: "map.png", mimeType: "image/png", sizeBytes: 3 };
    const withPhoto = queuedTurn("one", 1, "A", { parts: [...text("A"), photo] });
    const chat = openChat(chatDetail({ queuedTurns: two }), chatDetail({ revision: 9, queuedTurns: [withPhoto, two[1]!] }));
    gateway.on("PATCH", "/queued-turns/qturn_one", refusal(), { body: { queuedTurn: withPhoto } });

    await settle(editQueuedMessage(chat, { clientRequestId: "req_x", queuedTurnId: "qturn_one", original: "A", text: "Mine" }));
    expect(gateway.sent[1]?.body.parts).toEqual([...text("Mine"), photo]);
  });

  it("stops after a while and says the chat is busy", async () => {
    const chat = openChat(chatDetail({ queuedTurns: two }));
    gateway.on("DELETE", "/queued-turns/qturn_one", refuseUntil(1_000, { body: null }));
    const startedAt = Date.now();
    let endedAt = 0;

    const outcome = deleteQueuedMessage(chat, { clientRequestId: "req_delete", queuedTurnId: "qturn_one" }).finally(() => { endedAt = Date.now(); });

    expect(await settle(outcome)).toEqual({ failure: "busy" });
    expect(endedAt - startedAt).toBeLessThanOrEqual(12_000);
    expect(gateway.sent.length).toBeLessThanOrEqual(40);
  });

  it("deletes a message, and takes one that is already gone for deleted", async () => {
    const chat = openChat(chatDetail({ queuedTurns: two }));
    gateway.on("DELETE", "/queued-turns/qturn_one", { body: { queuedTurnId: "qturn_one", queueDepth: 1, cancellation: "cancelled" } });
    await settle(deleteQueuedMessage(chat, { clientRequestId: "req_delete", queuedTurnId: "qturn_one" }));
    expect(held.queuedTurns?.map((turn) => [turn.id, turn.position])).toEqual([["qturn_two", 1]]);

    gateway.detail = chatDetail({ queuedTurns: [] });
    gateway.on("DELETE", "/queued-turns/qturn_two", "no_answer");
    expect(await settle(deleteQueuedMessage(chat, { clientRequestId: "req_delete_2", queuedTurnId: "qturn_two" }))).toBeUndefined();
  });

  it("reports that a message has started when it can no longer be changed", async () => {
    const started = chatDetail({ turnRequestId: "req_one", queuedTurns: [queuedTurn("two", 1, "B")] });
    const chat = openChat(chatDetail({ queuedTurns: two }), started);
    gateway.on("PATCH", "/queued-turns/qturn_one", refusal());

    expect(await settle(editQueuedMessage(chat, { clientRequestId: "req_x", queuedTurnId: "qturn_one", original: "A", text: "C" }))).toEqual({ failure: "started" });
    expect(gateway.sent).toHaveLength(1);
  });

  it("saves an order, also of a queue that changed meanwhile", async () => {
    const chat = openChat(chatDetail({ queuedTurns: two }), chatDetail({ revision: 9, queuedTurns: [...two, queuedTurn("three", 3, "C")] }));
    gateway.on("PATCH", "/queued-turns/order", refusal(), (body) => ({
      body: { queuedTurns: (body.queuedTurnIds as string[]).map((id, index) => ({ ...queuedTurn(id.slice(6), index + 1, id), updatedAt: at })) },
    }));

    expect(await settle(moveQueuedMessage(chat, { clientRequestId: "req_move", order: ["qturn_two", "qturn_one"] }))).toBeUndefined();

    expect(gateway.sent.map((request) => request.body.queuedTurnIds)).toEqual([
      ["qturn_two", "qturn_one"], ["qturn_two", "qturn_one", "qturn_three"],
    ]);
    expect(held.queuedTurns?.map((turn) => turn.id)).toEqual(["qturn_two", "qturn_one", "qturn_three"]);
  });
});
