import { describe, expect, it } from "vitest";

import {
  MobileForkChatResponseSchema,
  MobileRewindChatResponseSchema,
  MobileChatRewindStateSchema,
  branchingErrorText,
  messageBranchActions,
  rewindMarkerText,
  rewindUndoable,
} from "../../packages/contracts/src/mobile-chat-branching.js";

const rewind = {
  id: "rwd_abcdefgh12",
  chatId: "chat_1",
  throughMessageId: "msg_4",
  throughSeq: 4,
  hiddenMessages: 3,
  revisionAfter: 9,
  status: "applied",
  filesRestored: false,
  createdAt: "2026-12-09T17:00:00.000Z",
};

describe("M5.7/M5.8 fork and rewind on phones", () => {
  it("offers Fork on any saved message and Rewind only where something comes after it", () => {
    expect(messageBranchActions({ saved: true, latest: false, running: false })).toEqual(["fork", "rewind"]);
    // Nothing after the last message: the computer answers "nothing to rewind".
    expect(messageBranchActions({ saved: true, latest: true, running: false })).toEqual(["fork"]);
    // A run is going: rewinding needs "Stop and rewind", which the phone does not offer yet.
    expect(messageBranchActions({ saved: true, latest: false, running: true })).toEqual(["fork"]);
    // A message still on its way has no id the computer knows.
    expect(messageBranchActions({ saved: false, latest: false, running: false })).toEqual([]);
  });

  it("says what a rewind hid, and files only when they were restored", () => {
    expect(rewindMarkerText(MobileChatRewindStateSchema.parse({ latest: rewind }).latest!)).toBe("Rewound · 3 messages hidden");
    expect(rewindMarkerText({ ...rewind, hiddenMessages: 1 })).toBe("Rewound · 1 message hidden");
    expect(rewindMarkerText({ ...rewind, filesRestored: true })).toBe("Rewound · 3 messages hidden, files restored");
  });

  it("keeps Undo on the marker until it is undone", () => {
    expect(rewindUndoable(rewind)).toBe(true);
    expect(rewindUndoable({ ...rewind, status: "undone" })).toBe(false);
    expect(rewindUndoable(null)).toBe(false);
  });

  it("reads the producer's answers leniently", () => {
    const record = { chat: { id: "chat_2", title: "Fork · Flaky reconnect test", revision: 1, extra: true } };
    expect(MobileForkChatResponseSchema.parse({ record, parent: { chatId: "chat_1", title: "Flaky" }, copiedMessages: 4 }).record.chat.id).toBe("chat_2");
    expect(MobileRewindChatResponseSchema.parse({ rewind, record: { chat: { id: "chat_1", revision: 9 } } }).rewind.hiddenMessages).toBe(3);
  });

  it("shows only the computer's reviewed refusals, never raw text", () => {
    expect(branchingErrorText({ error: { code: "chat_conflict", message: "This rewind can't be undone after a new message." } }, "rewind"))
      .toBe("This rewind can't be undone after a new message.");
    expect(branchingErrorText({ error: { code: "internal", message: "relation chat_rewinds does not exist" } }, "rewind"))
      .toBe("Could not rewind. Try again.");
    expect(branchingErrorText(null, "fork")).toBe("Could not fork this chat. Try again.");
    expect(branchingErrorText({ error: { code: "service_unavailable", message: "x" } }, "undo")).toBe("Could not undo. Try again.");
  });
});

describe("M5.10 out of credit on phones", () => {
  it("keeps the message and offers the person's own accounts before another model", async () => {
    const { creditOutView, isCreditOut } = await import("../../packages/contracts/src/mobile-chat-credit.js");
    expect(isCreditOut("insufficient_credit")).toBe(true);
    expect(isCreditOut("budget_exceeded")).toBe(true);
    expect(isCreditOut("run_failed")).toBe(false);
    expect(isCreditOut(undefined)).toBe(false);

    expect(creditOutView("insufficient_credit", [{ id: "claude", label: "Claude" }, { id: "codex", label: "Codex" }, { id: "pi", label: "Pi" }])).toEqual({
      title: "Matrix AI credit is used up",
      body: "Message saved · nothing charged without asking.",
      actions: [
        { kind: "account", id: "claude", label: "Use my Claude account" },
        { kind: "account", id: "codex", label: "Use my Codex account" },
        { kind: "choose", id: "choose", label: "Choose another model" },
      ],
    });
    expect(creditOutView("budget_exceeded", []).title).toBe("Your monthly AI budget is reached");
    expect(creditOutView("budget_exceeded", []).actions).toEqual([{ kind: "choose", id: "choose", label: "Choose another model" }]);
  });
});

describe("M5.10 which accounts can take the message", () => {
  it("lists ready own accounts, never Matrix-funded or refused routes", async () => {
    const { creditOutAccounts } = await import("../../packages/contracts/src/mobile-chat-credit.js");
    const base = { availability: "available", defaultSelection: {} };
    expect(creditOutAccounts([
      { ...base, id: "pi_matrix", driverKind: "matrix_pi", displayName: "Matrix AI", connectionState: "credit_required" },
      { ...base, id: "claude_1", driverKind: "claude", displayName: "Claude" },
      { ...base, id: "codex_1", driverKind: "codex", displayName: "Codex", availability: "auth_required" },
      { ...base, id: "opencode_1", driverKind: "opencode", displayName: "OpenCode", connectionState: "budget_exceeded" },
      { id: "hermes_1", driverKind: "hermes", displayName: "Hermes", availability: "available" },
      { ...base, id: "claude_2", driverKind: "claude", displayName: "Claude (work)" },
    ], "claude_2")).toEqual([{ id: "claude_1", label: "Claude" }]);
  });
});

describe("M5.9 memory controls on phones", () => {
  it("offers the per-chat save switch, never on a shared chat", async () => {
    const { chatMemoryView, MobileChatLearningSchema, CHAT_MEMORY_OFF } = await import("../../packages/contracts/src/mobile-chat-memory.js");
    const on = MobileChatLearningSchema.parse({ learning: "on", shared: false, revision: 2, extra: 1 });
    expect(chatMemoryView(on)).toEqual({
      title: "Memory",
      subtitle: "What this chat keeps",
      save: { title: "Save what I learn here", detail: "You can review each item later", value: true },
    });
    expect(chatMemoryView({ ...on, learning: "off" })?.save).toMatchObject({ value: false, detail: CHAT_MEMORY_OFF });
    expect(chatMemoryView({ ...on, shared: true })).toBeNull();
    expect(chatMemoryView(null)).toBeNull();
  });
});
