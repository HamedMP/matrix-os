import { describe, expect, it } from "vitest";
import type { CanonicalChatQueuedTurn } from "@matrix-os/contracts";
import {
  QUEUED_EDIT_PLACEHOLDER, QUEUED_EDIT_SAVE_FAILED, queuedTurnEditParts, queuedTurnEditText, queuedTurnStillQueued,
} from "@matrix-os/ui";

// The queued-turn edit rules Electron Desktop already had, now shared with Web: the draft takes the turn's text, a
// save replaces the queued turn in place keeping its references and attachments, and edit mode ends if the turn
// leaves the queue (the run claimed it).

const resource = { kind: "file" as const, id: "file_notes", label: "notes.md" };
const turn = {
  id: "qturn_edit", chatId: "chat_edit", clientRequestId: "req_edit", position: 1,
  parts: [{ type: "text", text: "First line" }, { type: "resource_reference", resource }, { type: "text", text: "Second line" }],
  selection: { instanceId: "codex_fixture", model: "gpt-5.6-sol" }, interactionMode: "default", permissionMode: "supervised",
  createdAt: "2026-12-10T01:00:00.000Z", updatedAt: "2026-12-10T01:00:00.000Z",
} as unknown as CanonicalChatQueuedTurn;

describe("shared queued-turn edit rules", () => {
  // Fault: Web and Electron drafted different text from the same queued turn.
  it("drafts the turn's text parts joined by newlines", () => {
    expect(queuedTurnEditText(turn)).toBe("First line\nSecond line");
  });

  // Fault: saving an edit dropped the turn's references or attachments, or kept its old text.
  it("replaces only the text, keeping the turn's other parts first", () => {
    expect(queuedTurnEditParts(turn, [{ type: "text", text: "Rewritten" }])).toEqual([
      { type: "resource_reference", resource }, { type: "text", text: "Rewritten" },
    ]);
  });

  // Fault: edit mode stayed on after the run claimed the turn, so a later send tried to patch a gone turn.
  it("knows when the edited turn has left the queue or the chat changed", () => {
    expect(queuedTurnStillQueued(turn, "chat_edit", [turn])).toBe(true);
    expect(queuedTurnStillQueued(turn, "chat_edit", [])).toBe(false);
    expect(queuedTurnStillQueued(turn, "chat_other", [turn])).toBe(false);
  });

  it("names the edit placeholder and the generic save failure", () => {
    expect(QUEUED_EDIT_PLACEHOLDER).toBe("Edit queued message…");
    expect(QUEUED_EDIT_SAVE_FAILED).toBe("The queued message could not be saved. Refresh and try again.");
  });
});
