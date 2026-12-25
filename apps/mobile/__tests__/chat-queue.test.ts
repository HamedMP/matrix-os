import {
  editedQueueParts, hasSteeredMessage, queuedMessages, queueSwap, steerTarget, swappedQueueOrder, withQueuedTurn, withSteeredMessage,
} from "@/lib/chat-queue";

import { chatDetail, queuedTurn, steeredMessage } from "./chat-queue-fixtures";

const drive = { kind: "chat", id: "chat_two", label: "Budget" };
const pinned = { version: 1, requestHash: "a".repeat(64), chats: [], routineCreation: "matrix" };
const photo = { type: "attachment_reference", attachmentId: "mobile_upload_1", kind: "image", label: "map.png", mimeType: "image/png", sizeBytes: 3, ownerReference: "temporary/desktop-chat/map.png" };
// Added to the queue by the agent's own machinery, not by the person.
const automation = queuedTurn("auto", 2, "Digest", { clientRequestId: `req_slack_summary_${"a".repeat(40)}` });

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
  it("lists the person's messages in the order they will run, one without words by what it carries", () => {
    const wordless = queuedTurn("four", 4, "", { parts: [photo] });
    const detail = chatDetail({ queuedTurns: [wordless, queuedTurn("three", 3, "Then trains"), automation, queuedTurn("two", 1, "And a hotel")] });

    expect(queuedMessages(detail)).toEqual([
      { id: "qturn_two", label: "And a hotel", text: "And a hotel", editable: true, steerable: true, hasAttachments: false },
      { id: "qturn_three", label: "Then trains", text: "Then trains", editable: true, steerable: true, hasAttachments: false },
      { id: "qturn_four", label: "map.png", text: "", editable: true, steerable: true, hasAttachments: true },
    ]);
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
});

it("moves a message past its neighbour on screen, no further than the ends, and leaves the hidden ones where they are", () => {
  const turns = [queuedTurn("one", 1, "A"), automation, queuedTurn("three", 3, "B"), queuedTurn("four", 4, "C")];
  const moved = (direction: "up" | "down") => swappedQueueOrder(turns, queueSwap(turns, "qturn_three", direction)!);

  expect(moved("up")).toEqual(["qturn_three", "qturn_auto", "qturn_one", "qturn_four"]);
  expect(moved("down")).toEqual(["qturn_one", "qturn_auto", "qturn_four", "qturn_three"]);
  expect(queueSwap(turns, "qturn_one", "up")).toBeNull();
  expect(queueSwap(turns, "qturn_four", "down")).toBeNull();
  expect(queueSwap(turns, "qturn_gone", "up")).toBeNull();
});

it("replaces a message's words, keeps everything else in its place, and never leaves it empty", () => {
  const edited = (parts: unknown[], words: string) => editedQueueParts(queuedTurn("two", 1, "", { parts }), words);
  const [look, closely] = [{ type: "text", text: "Look" }, { type: "text", text: "closely" }];

  expect(edited([look, photo, closely], "  Look again ")).toEqual([{ type: "text", text: "Look again" }, photo]);
  expect(edited([photo], "What is this?")).toEqual([{ type: "text", text: "What is this?" }, photo]);
  expect(edited([look, photo], " ")).toEqual([photo]);
  expect(edited([look], " ")).toBeNull();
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

describe("showing an accepted change before the chat is read again", () => {
  it("adds a queued message once, and not after it has started", () => {
    const two = queuedTurn("two", 1, "A");
    const started = chatDetail({ turnRequestId: "req_two" });
    const added = withQueuedTurn(chatDetail(), two);

    expect(added.queuedTurns).toEqual([two]);
    expect(withQueuedTurn(added, two)).toBe(added);
    expect(withQueuedTurn(started, two)).toBe(started);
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
