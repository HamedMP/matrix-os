import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";

import {
  editedQueueParts,
  hasArrived,
  hasSteeredMessage,
  movedQueueOrder,
  queuedMessages,
  steerTarget,
  withoutQueuedTurn,
  withQueuedTurn,
  withQueueOrder,
  withSteeredMessage,
} from "@/lib/chat-queue";

import { chatDetail, queuedTurn, steeredMessage } from "./chat-queue-fixtures";

const drive = { kind: "chat", id: "chat_two", label: "Budget" };
const pinned = { version: 1, requestHash: "a".repeat(64), chats: [], routineCreation: "matrix" };
const photo = { type: "attachment_reference", attachmentId: "mobile_upload_1", kind: "image", label: "map.png", mimeType: "image/png", sizeBytes: 3, ownerReference: "temporary/desktop-chat/map.png" };
// Added to the queue by the agent's own machinery, not by the person.
const automation = queuedTurn("auto", 2, "Digest", { clientRequestId: `req_slack_summary_${"a".repeat(40)}` });

const ids = (detail: CanonicalChatDetailResponse) => detail.queuedTurns?.map((turn) => turn.id);

describe("what can be steered", () => {
  it.each(["accepted", "running", "waiting_for_approval", "waiting_for_input"])("takes a message while the run is %s", (status) => {
    expect(steerTarget(chatDetail({ status }))).toEqual({ runId: "run_one", turnId: "cturn_one" });
  });

  it.each([
    ["the agent takes nothing during a run", chatDetail({ steering: "none" })],
    ["the run has ended", chatDetail({ status: "completed" })],
    ["the run is fixed to the context it started with", chatDetail({ runContext: { routineCreation: "matrix" } })],
    ["there is no chat yet", null],
  ])("offers nothing when %s", (_label, detail) => {
    expect(steerTarget(detail)).toBeNull();
  });
});

describe("the queued messages shown", () => {
  it("lists the person's messages in the order they will run", () => {
    const detail = chatDetail({ queuedTurns: [queuedTurn("three", 3, "Then trains"), automation, queuedTurn("two", 1, "And a hotel")] });

    expect(queuedMessages(detail)).toEqual([
      { id: "qturn_two", label: "And a hotel", text: "And a hotel", editable: true, steerable: true, hasAttachments: false },
      { id: "qturn_three", label: "Then trains", text: "Then trains", editable: true, steerable: true, hasAttachments: false },
    ]);
  });

  it("names a message without words by what it carries", () => {
    const [message] = queuedMessages(chatDetail({ queuedTurns: [queuedTurn("two", 1, "", { parts: [photo] })] }));

    expect(message).toMatchObject({ label: "map.png", text: "", hasAttachments: true });
  });

  it("does not offer Steer for a message that refers to another chat, nor any change to one with fixed context", () => {
    const [reference, fixed] = queuedMessages(chatDetail({
      queuedTurns: [
        queuedTurn("two", 1, "", { parts: [{ type: "text", text: "Compare" }, { type: "resource_reference", resource: drive }] }),
        queuedTurn("three", 2, "Set it up", { context: pinned }),
      ],
    }));

    expect(reference).toMatchObject({ editable: true, steerable: false });
    expect(fixed).toMatchObject({ editable: false, steerable: false });
  });

  it("lists nothing for a chat without a queue", () => {
    expect(queuedMessages(chatDetail())).toEqual([]);
    expect(queuedMessages(null)).toEqual([]);
  });
});

describe("moving a queued message", () => {
  const turns = [queuedTurn("one", 1, "A"), automation, queuedTurn("three", 3, "B"), queuedTurn("four", 4, "C")];

  it("trades places with its neighbour on screen and leaves the hidden ones where they are", () => {
    expect(movedQueueOrder(turns, "qturn_three", "up")).toEqual(["qturn_three", "qturn_auto", "qturn_one", "qturn_four"]);
    expect(movedQueueOrder(turns, "qturn_three", "down")).toEqual(["qturn_one", "qturn_auto", "qturn_four", "qturn_three"]);
  });

  it("goes no further than the ends", () => {
    expect(movedQueueOrder(turns, "qturn_one", "up")).toBeNull();
    expect(movedQueueOrder(turns, "qturn_four", "down")).toBeNull();
    expect(movedQueueOrder(turns, "qturn_gone", "up")).toBeNull();
  });
});

describe("editing a queued message", () => {
  it("replaces the words and keeps everything else in its place", () => {
    const parts = [{ type: "text", text: "Look" }, photo, { type: "text", text: "closely" }];

    expect(editedQueueParts(queuedTurn("two", 1, "", { parts }), "  Look again ")).toEqual([{ type: "text", text: "Look again" }, photo]);
    expect(editedQueueParts(queuedTurn("two", 1, "", { parts: [photo] }), "What is this?")).toEqual([{ type: "text", text: "What is this?" }, photo]);
  });

  it("can take the words out only when something is left", () => {
    expect(editedQueueParts(queuedTurn("two", 1, "", { parts: [{ type: "text", text: "Look" }, photo] }), " ")).toEqual([photo]);
    expect(editedQueueParts(queuedTurn("two", 1, "Look"), " ")).toBeNull();
  });
});

describe("whether a message arrived", () => {
  it("finds a queued message in the queue, and in the chat once it has started", () => {
    expect(hasArrived(chatDetail({ queuedTurns: [queuedTurn("two", 1, "A")] }), "req_two")).toBe(true);
    expect(hasArrived(chatDetail({ turnRequestId: "req_two" }), "req_two")).toBe(true);
    expect(hasArrived(chatDetail(), "req_two")).toBe(false);
  });

  it("finds a steered message only among what was added to that run since", () => {
    const parts = [{ type: "text" as const, text: "Only trains" }];
    const target = { runId: "run_one", turnId: "cturn_one" };
    const detail = chatDetail({ steered: [steeredMessage("Only trains")] });

    expect(hasSteeredMessage(detail, { target, parts, afterSeq: 1 })).toBe(true);
    expect(hasSteeredMessage(detail, { target, parts, afterSeq: 2 })).toBe(false);
    expect(hasSteeredMessage(detail, { target: { runId: "run_two", turnId: "cturn_two" }, parts, afterSeq: 1 })).toBe(false);
    expect(hasSteeredMessage(detail, { target, parts: [{ type: "text", text: "Only buses" }], afterSeq: 1 })).toBe(false);
  });
});

describe("showing an accepted change before the chat is read again", () => {
  it("adds a queued message once, and not after it has started", () => {
    const added = withQueuedTurn(chatDetail(), queuedTurn("two", 1, "A"));

    expect(ids(added)).toEqual(["qturn_two"]);
    expect(withQueuedTurn(added, queuedTurn("two", 1, "A"))).toBe(added);
    const started = chatDetail({ turnRequestId: "req_two" });
    expect(withQueuedTurn(started, queuedTurn("two", 1, "A"))).toBe(started);
  });

  it("takes a message out and closes the gap", () => {
    const detail = chatDetail({ queuedTurns: [queuedTurn("one", 1, "A"), queuedTurn("two", 2, "B"), queuedTurn("three", 3, "C")] });
    const left = withoutQueuedTurn(detail, "qturn_two");

    expect(left.queuedTurns?.map((turn) => [turn.id, turn.position])).toEqual([["qturn_one", 1], ["qturn_three", 2]]);
    expect(withoutQueuedTurn(left, "qturn_two")).toBe(left);
  });

  it("takes over an order for the messages still queued", () => {
    const detail = chatDetail({ queuedTurns: [queuedTurn("one", 1, "A"), queuedTurn("two", 2, "B")] });

    expect(queuedMessages(withQueueOrder(detail, ["qturn_two", "qturn_one"])).map((message) => message.id)).toEqual(["qturn_two", "qturn_one"]);
    // Someone added a message meanwhile: the order no longer describes this queue.
    expect(withQueueOrder(detail, ["qturn_two"])).toBe(detail);
  });

  it("adds a steered message once and takes its queued row out, also when a newer chat arrived first", () => {
    const answer = { runId: "run_one", turnId: "cturn_one", message: steeredMessage("A"), steering: "accepted" } as never;
    const before = chatDetail({ queuedTurns: [queuedTurn("two", 1, "A")] });
    const newer = chatDetail({ revision: 12, queuedTurns: [queuedTurn("two", 1, "A")], steered: [steeredMessage("A")] });

    for (const detail of [before, newer]) {
      const steered = withSteeredMessage(detail, answer, "qturn_two");
      expect(steered.messages.map((message) => message.id)).toEqual(["msg_first", "msg_steered"]);
      expect(steered.queuedTurns).toEqual([]);
      expect(steered.record.chat.revision).toBe(detail.record.chat.revision);
    }
  });
});
