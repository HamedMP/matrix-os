import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";

import {
  buildTranscript,
  isOptimisticMessageDelivered,
  optimisticTranscriptMessage,
  withLocalAttachments,
  type OptimisticUserMessage,
} from "../lib/canonical-chat-transcript";

// The contracts barrel pulls in ESM-only micromark, which Jest cannot load.
jest.mock("micromark", () => ({ micromark: jest.fn() }));
jest.mock("micromark-extension-gfm", () => ({ gfm: jest.fn(), gfmHtml: jest.fn() }));

function userMessage(id: string, seq: number, text: string) {
  return {
    id,
    chatId: "chat_1",
    role: "user",
    state: "committed",
    seq,
    parts: [{ type: "text", text }],
    createdAt: "2026-09-09T00:00:00.000Z",
  };
}

function turn(clientRequestId: string, inputMessageId: string) {
  return { id: `cturn_${inputMessageId}`, chatId: "chat_1", clientRequestId, inputMessageId };
}

function detailWith(
  messages: ReturnType<typeof userMessage>[],
  turns: ReturnType<typeof turn>[] = [],
  chatId = "chat_1",
) {
  return {
    record: { chat: { id: chatId } },
    runs: [],
    turns,
    activities: [],
    messages,
  } as unknown as CanonicalChatDetailResponse;
}

const optimistic: OptimisticUserMessage = {
  id: "optimistic-req_mine",
  chatId: "chat_1",
  text: "Ship it",
  turnRequestId: "req_mine",
  createdAt: 1_700_000_000_000,
};

describe("optimistic user messages", () => {
  it("renders as a user message on its way", () => {
    expect(optimisticTranscriptMessage(optimistic)).toEqual({
      id: "optimistic-req_mine",
      role: "user",
      turnRequestId: "req_mine",
      text: "Ship it",
      toolCalls: [],
      activities: [],
      isRunning: false,
      createdAt: 1_700_000_000_000,
      delivery: "sending",
    });
  });

  it("is no longer on its way once the computer has admitted it", () => {
    expect(optimisticTranscriptMessage({ ...optimistic, messageId: "msg_3" })).not.toHaveProperty("delivery");
  });

  it("is marked as not sent when its send failed, and says when it cannot be sent again as it is", () => {
    expect(optimisticTranscriptMessage({ ...optimistic, failed: true })).toMatchObject({
      delivery: "failed",
      retryBlocked: false,
    });
    expect(optimisticTranscriptMessage({ ...optimistic, failed: true, retryBlocked: true })).toMatchObject({
      delivery: "failed",
      retryBlocked: true,
    });
  });

  it("is delivered once the detail holds the message of the turn admitted for this send", () => {
    expect(isOptimisticMessageDelivered(null, optimistic)).toBe(false);
    expect(isOptimisticMessageDelivered(detailWith([userMessage("msg_1", 1, "Hello")]), optimistic)).toBe(false);
    expect(isOptimisticMessageDelivered(
      detailWith([userMessage("msg_3", 3, "Ship it")], [turn("req_mine", "msg_3")]),
      optimistic,
    )).toBe(true);
  });

  it("is not delivered by the same text sent by another client or participant", () => {
    const detail = detailWith([userMessage("msg_3", 3, "Ship it")], [turn("req_theirs", "msg_3")]);
    expect(isOptimisticMessageDelivered(detail, optimistic)).toBe(false);
  });

  it("waits for the turn's message, not just the turn", () => {
    const detail = detailWith([userMessage("msg_1", 1, "Hello")], [turn("req_mine", "msg_3")]);
    expect(isOptimisticMessageDelivered(detail, optimistic)).toBe(false);
  });

  it("falls back to the admitted message id when the turn is not in the detail", () => {
    const admitted = { ...optimistic, messageId: "msg_3" };
    expect(isOptimisticMessageDelivered(detailWith([userMessage("msg_3", 3, "Ship it")]), admitted)).toBe(true);
    expect(isOptimisticMessageDelivered(detailWith([userMessage("msg_4", 4, "Ship it")]), admitted)).toBe(false);
  });

  it("ignores another chat's detail", () => {
    const other = detailWith([userMessage("msg_3", 3, "Ship it")], [turn("req_mine", "msg_3")], "chat_other");
    expect(isOptimisticMessageDelivered(other, optimistic)).toBe(false);
  });
});

describe("attachments in the transcript", () => {
  const place = "temporary/desktop-chat/att_a1b2c3d4a1b2c3d4a1b2c3d4a1b2c3d4-flowers.jpg";
  const photoPart = {
    type: "attachment_reference", attachmentId: "mobile_upload_att_a1b2c3d4a1b2c3d4a1b2c3d4a1b2c3d4", kind: "image", label: "flowers.jpg",
    mimeType: "image/jpeg", sizeBytes: 2_048, ownerReference: place,
  };
  const filePart = { type: "attachment_reference", attachmentId: "shell_upload_9f", kind: "file", label: "notes.txt" };

  function sentWith(parts: unknown[]) {
    return detailWith([{ ...userMessage("msg_1", 1, ""), parts } as unknown as ReturnType<typeof userMessage>]);
  }

  it("lists what a message was sent with, after its text", () => {
    const [message] = buildTranscript(sentWith([{ type: "text", text: "What is this?" }, photoPart, filePart]));

    expect(message).toMatchObject({
      text: "What is this?",
      attachments: [
        { id: "mobile_upload_att_a1b2c3d4a1b2c3d4a1b2c3d4a1b2c3d4", label: "flowers.jpg", kind: "image", path: place },
        { id: "shell_upload_9f", label: "notes.txt", kind: "file" },
      ],
    });
    // An attachment the message gives no place for has none to show it from.
    expect(message!.attachments![1]).not.toHaveProperty("path");
  });

  it("keeps a message of attachments alone, with no text", () => {
    expect(buildTranscript(sentWith([photoPart]))).toMatchObject([{ text: "", attachments: [{ label: "flowers.jpg" }] }]);
  });

  it("leaves attachments out of a message that has none", () => {
    expect(buildTranscript(detailWith([userMessage("msg_1", 1, "Ship it")]))[0]).not.toHaveProperty("attachments");
  });

  it("shows a message being sent with the phone's own copies of its attachments", () => {
    const message = optimisticTranscriptMessage({
      ...optimistic,
      text: "",
      attachments: [{
        id: "att_a1b2c3d4a1b2c3d4a1b2c3d4a1b2c3d4", uri: "file:///cache/flowers.jpg", name: "flowers.jpg", mimeType: "image/jpeg", kind: "image", sizeBytes: 2_048,
      }],
    });

    expect(message.attachments).toEqual([{
      id: "att_a1b2c3d4a1b2c3d4a1b2c3d4a1b2c3d4", label: "flowers.jpg", kind: "image", path: place, localUri: "file:///cache/flowers.jpg",
    }]);
  });

  it("goes on showing a sent attachment from the phone once the computer's copy of the message takes over", () => {
    const transcript = buildTranscript(sentWith([photoPart, filePart]));

    const shown = withLocalAttachments(transcript, { [place]: "file:///cache/flowers.jpg" });

    expect(shown[0]!.attachments).toMatchObject([
      { label: "flowers.jpg", path: place, localUri: "file:///cache/flowers.jpg" },
      { label: "notes.txt" },
    ]);
    expect(shown[0]!.attachments![1]).not.toHaveProperty("localUri");
  });

  it("returns the same messages when none was sent from this phone", () => {
    const transcript = buildTranscript(sentWith([photoPart]));

    expect(withLocalAttachments(transcript, {})).toBe(transcript);
    expect(withLocalAttachments(transcript, { "temporary/desktop-chat/other.jpg": "file:///cache/other.jpg" })).toBe(transcript);
  });
});

describe("turns that did not finish", () => {
  const at = "2026-09-09T00:00:00.000Z";

  function runFor(turnId: string, status: string, extra: Record<string, unknown> = {}) {
    return {
      id: `run_${turnId}`, chatId: "chat_1", turnId: `cturn_${turnId}`, attempt: 1, status,
      createdAt: at, updatedAt: at, completedAt: at, ...extra,
    };
  }

  function runError(turnId: string, error: Record<string, unknown>) {
    return { id: `act_${turnId}`, type: "run.error", runId: `run_${turnId}`, sequence: 1, occurredAt: at, error };
  }

  const retryable = { code: "service_unavailable", safeMessage: "Connection lost. Reconnect or try again.", retryable: true, recoveryActions: ["retry"] };

  function failedChat({
    status = "failed",
    error = retryable as Record<string, unknown> | null,
    failedTurn = "b",
  }: { status?: string; error?: Record<string, unknown> | null; failedTurn?: string } = {}) {
    const turns = ["a", "b"].map((id, index) => ({
      id: `cturn_${id}`, chatId: "chat_1", clientRequestId: `req_${id}`, inputMessageId: `msg_${id}`,
      baseMessageSeq: index * 2, status: "completed", createdAt: at, updatedAt: at,
    }));
    return {
      record: { chat: { id: "chat_1", revision: 4 } },
      turns,
      runs: turns.map(({ id }) => {
        const turnId = id.replace("cturn_", "");
        return turnId === failedTurn ? runFor(turnId, status) : runFor(turnId, "completed");
      }),
      activities: error ? [runError(failedTurn, error)] : [],
      messages: [userMessage("msg_a", 1, "First"), userMessage("msg_b", 3, "Second")],
    } as unknown as CanonicalChatDetailResponse;
  }

  function noticeOf(detail: CanonicalChatDetailResponse) {
    return buildTranscript(detail).find((message) => message.notice);
  }

  it("offers to run the chat's latest turn again when its failure says a retry can help", () => {
    expect(noticeOf(failedChat())).toMatchObject({
      role: "system",
      text: "Connection lost. Reconnect or try again.",
      notice: { tone: "failed", retryTurnId: "cturn_b" },
    });
  });

  it.each([
    ["the computer does not call it retryable", { ...retryable, retryable: false }],
    ["its recovery is not a retry", { ...retryable, recoveryActions: ["select_provider"] }],
    ["the reviewed failure says to check progress first", {
      code: "run_failed", safeMessage: "The agent timed out. Check progress before trying again.",
      retryable: true, recoveryActions: ["retry"],
    }],
  ])("does not offer a retry when %s", (_label, error) => {
    const notice = noticeOf(failedChat({ error }));
    expect(notice?.notice).toEqual({ tone: "failed" });
  });

  it("does not offer a retry for a failure without a reported error", () => {
    expect(noticeOf(failedChat({ error: null }))).toMatchObject({
      text: "The agent could not finish. Try again.",
      notice: { tone: "failed" },
    });
    expect(noticeOf(failedChat({ error: null }))?.notice?.retryTurnId).toBeUndefined();
  });

  it("does not offer a retry for an earlier turn: the computer only runs the latest one again", () => {
    const notice = noticeOf(failedChat({ failedTurn: "a" }));
    expect(notice).toMatchObject({ text: "Connection lost. Reconnect or try again.", notice: { tone: "failed" } });
    expect(notice?.notice?.retryTurnId).toBeUndefined();
  });

  it("says a stopped turn stopped, with nothing to retry", () => {
    expect(noticeOf(failedChat({ status: "aborted", error: null }))).toMatchObject({
      text: "Agent work stopped.",
      notice: { tone: "stopped" },
    });
  });
});

describe("runs that end without a reply", () => {
  const at = "2026-09-09T00:00:00.000Z";

  function run(id: string, status: string) {
    return {
      id, chatId: "chat_1", turnId: "cturn_1", attempt: 1, status, outcome: status, driverKind: "codex",
      selection: { model: "codex:gpt-6-luna" },
      createdAt: at, updatedAt: at, startedAt: at, completedAt: at,
    };
  }

  function command(runId: string, status: string) {
    return {
      id: `act_${runId}`, chatId: "chat_1", runId, sequence: 1, occurredAt: at, type: "agent.activity",
      activityId: `call_${runId}`, kind: "command", label: "Run command", status,
      preview: "curl -sI https://example.com", previewKind: "command", summary: "Command failed.",
    };
  }

  function chatWith(runs: unknown[], activities: unknown[]) {
    return {
      record: { chat: { id: "chat_1", revision: 4 } },
      turns: [{
        id: "cturn_1", chatId: "chat_1", clientRequestId: "req_1", inputMessageId: "msg_q",
        baseMessageSeq: 0, createdAt: at, updatedAt: at,
      }],
      runs,
      activities,
      messages: [userMessage("msg_q", 1, "Run curl")],
    } as unknown as CanonicalChatDetailResponse;
  }

  /** Oldest first, as the chat reads. */
  const read = (detail: CanonicalChatDetailResponse) => buildTranscript(detail).reverse();

  it("shows the failed command that is all a finished run left", () => {
    const [question, steps, ...rest] = read(chatWith([run("run_1", "completed")], [command("run_1", "failed")]));

    expect(question).toMatchObject({ id: "msg_q" });
    expect(steps).toMatchObject({
      role: "assistant",
      text: "",
      isRunning: false,
      activities: [{ label: "Run command", state: "failed", preview: "curl -sI https://example.com" }],
    });
    // There is no reply to copy or share, and nothing says the run failed.
    expect(steps).not.toHaveProperty("endsTurn");
    expect(rest).toEqual([]);
  });

  it.each([
    ["aborted", "stopped"],
    ["failed", "failed"],
  ])("leaves a run that ended as %s to its one notice, even with a step that never ended", (status, tone) => {
    const [question, notice, ...rest] = read(chatWith([run("run_1", status)], [command("run_1", "running")]));

    expect(question).toMatchObject({ id: "msg_q" });
    expect(notice!.notice).toEqual({ tone });
    expect(rest).toEqual([]);
  });

  it("adds nothing for a finished run that left no steps", () => {
    expect(read(chatWith([run("run_1", "completed")], [])).map((message) => message.id)).toEqual(["msg_q"]);
  });
});

describe("where a reply ends", () => {
  const at = "2026-09-09T00:00:00.000Z";

  function assistantMessage(id: string, seq: number, text: string, runId?: string, turnId?: string) {
    return {
      id, chatId: "chat_1", role: "assistant", state: "committed", seq,
      ...(runId ? { runId } : {}),
      ...(turnId ? { turnId } : {}),
      parts: [{ type: "text", text }], createdAt: at,
    };
  }

  function chatWith(messages: unknown[], runStatus = "completed") {
    return {
      record: { chat: { id: "chat_1" } },
      turns: [],
      runs: [{
        id: "run_1", chatId: "chat_1", turnId: "cturn_1", attempt: 1, status: runStatus,
        createdAt: at, updatedAt: at, startedAt: at, completedAt: at,
      }],
      activities: [],
      messages,
    } as unknown as CanonicalChatDetailResponse;
  }

  it("marks only the last of a run's replies as the end of its turn", () => {
    const transcript = buildTranscript(chatWith([
      userMessage("msg_q", 1, "Build it"),
      { ...assistantMessage("msg_first", 2, "Looking at the files first.", "run_1"),
        parts: [{ type: "text", text: "Looking at the files first." }, { type: "tool_request", toolCallId: "call_1", label: "Read files" }] },
      assistantMessage("msg_last", 4, "Done. It has a daily checklist.", "run_1"),
    ]));

    const byId = Object.fromEntries(transcript.map((message) => [message.id, message]));
    expect(byId.msg_last).toMatchObject({ endsTurn: true });
    expect(byId.msg_first!.endsTurn).toBeUndefined();
    expect(byId.msg_q!.endsTurn).toBeUndefined();
  });

  it("marks only the latest attempt of a turn, so a retried turn ends once", () => {
    const run = (id: string, attempt: number, status: string) => ({
      id, chatId: "chat_1", turnId: "cturn_1", attempt, status,
      createdAt: at, updatedAt: at, startedAt: at, completedAt: at,
    });
    const detail = (retryStatus: string) => ({
      record: { chat: { id: "chat_1" } },
      turns: [],
      runs: [run("run_failed", 1, "failed"), run("run_retry", 2, retryStatus)],
      activities: [],
      messages: [
        userMessage("msg_q", 1, "Build it"),
        assistantMessage("msg_partial", 2, "Starting on the app.", "run_failed"),
        assistantMessage("msg_retry", 3, "Done. It has a daily checklist.", "run_retry"),
      ],
    } as unknown as CanonicalChatDetailResponse);

    for (const status of ["running", "completed"]) {
      const byId = Object.fromEntries(buildTranscript(detail(status)).map((message) => [message.id, message]));
      expect(byId.msg_partial!.endsTurn).toBeUndefined();
      expect(byId.msg_retry).toMatchObject({ endsTurn: true });
    }
  });

  it.each(["failed omitted", "both omitted"])("ends an older retried turn once with %s", (missing) => {
    const retry = {
      id: "run_retry", chatId: "chat_1", turnId: "cturn_1", attempt: 2, status: "completed",
      createdAt: at, updatedAt: at, startedAt: at, completedAt: at,
    };
    const detail = {
      ...chatWith([]),
      runs: missing === "both omitted" ? [] : [retry],
      messages: [
        assistantMessage("msg_partial", 2, "Starting on the app.", "run_failed", "cturn_1"),
        assistantMessage("msg_retry", 3, "Done. It has a daily checklist.", "run_retry", "cturn_1"),
        assistantMessage("msg_next", 5, "Added a weekly view.", "run_next", "cturn_2"),
      ],
    } as unknown as CanonicalChatDetailResponse;
    const byId = Object.fromEntries(buildTranscript(detail).map((message) => [message.id, message]));
    expect(byId.msg_partial!.endsTurn).toBeUndefined();
    expect(byId.msg_retry).toMatchObject({ endsTurn: true });
    expect(byId.msg_next).toMatchObject({ endsTurn: true });
  });

  it("keeps an older reply's actions hidden when a known retry has not replied yet", () => {
    const detail = chatWith([
      assistantMessage("msg_partial", 2, "Starting on the app.", "run_failed", "cturn_1"),
    ], "running");
    const reply = buildTranscript(detail).find((message) => message.id === "msg_partial");
    expect(reply).toBeDefined();
    expect(reply!.endsTurn).toBeUndefined();
  });

  it("does not guess a turn end for a missing run without turn identity", () => {
    const [reply] = buildTranscript(chatWith([assistantMessage("msg_unknown", 2, "Partial", "run_missing")]));
    expect(reply!.endsTurn).toBeUndefined();
  });

  it("treats a reply that belongs to no run as a turn of its own", () => {
    const [reply] = buildTranscript(chatWith([assistantMessage("msg_alone", 1, "Hello")]));
    expect(reply).toMatchObject({ id: "msg_alone", endsTurn: true });
  });
});
