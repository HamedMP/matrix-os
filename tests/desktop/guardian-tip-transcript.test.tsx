// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalChatMessage } from "@matrix-os/contracts";
import { createGuardianTipsClient } from "@matrix-os/ui/guardian-tips";
import { ConversationTranscript } from "../../desktop/src/renderer/src/components/conversation/transcript";
import { canonicalChatPresentation } from "../../desktop/src/renderer/src/features/chat/canonical-chat-presentation";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";

// Electron Desktop chat: a Guardian tip is a turnless assistant message the gateway appends.

const TIP_ID = `msg_guardian_${"cd34".repeat(8)}`;
const TIP_TEXT = "Your apps are still building. Give it a minute.";

function serverMessage(id: string, seq: number, text: string, createdAt: string): CanonicalChatMessage {
  return { id, chatId: "", seq, role: "assistant", state: "committed", parts: [{ type: "text", text }], createdAt } as CanonicalChatMessage;
}

function transcriptWith(...extra: Array<{ id: string; text: string }>) {
  const { snapshot } = createCanonicalChatFixture("completed");
  const chatId = snapshot.chat.id;
  const lastSeq = Math.max(...snapshot.messages.map((message) => message.seq));
  const messages = [
    ...snapshot.messages,
    ...extra.map((item, index) => ({ ...serverMessage(item.id, lastSeq + index + 1, item.text, snapshot.messages[0]!.createdAt), chatId })),
  ];
  return { ...snapshot, messages };
}

describe("Electron Desktop Guardian tips", () => {
  beforeEach(() => {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("presents a turnless Guardian tip after the earlier turn, without a work receipt", () => {
    const input = transcriptWith({ id: TIP_ID, text: TIP_TEXT });
    const views = canonicalChatPresentation(input);
    const tip = views.at(-1)!;
    expect(views).toHaveLength(2);
    expect(tip).toMatchObject({ id: TIP_ID, active: false, work: [], standalone: true,
      final: { kind: "message", id: TIP_ID, role: "assistant", markdown: TIP_TEXT } });
  });

  it("leaves other turnless assistant messages out, as before", () => {
    const base = canonicalChatPresentation(transcriptWith());
    const views = canonicalChatPresentation(transcriptWith({ id: "msg_guardian_reply", text: "Not a tip" }, { id: "msg_server_note", text: "Other" }));
    expect(views.map((view) => view.id)).toEqual(base.map((view) => view.id));
  });

  it("renders the tip with Stop these tips, and only on the tip", async () => {
    const post = vi.fn(async () => ({ muted: true }));
    const guardianTips = createGuardianTipsClient({ get: vi.fn(), post });
    render(<ConversationTranscript turns={canonicalChatPresentation(transcriptWith())} callbacks={{ copyText: vi.fn(), guardianTips }} />);
    const receipts = screen.queryAllByText(/Worked for/).length;
    cleanup();
    render(<ConversationTranscript turns={canonicalChatPresentation(transcriptWith({ id: TIP_ID, text: TIP_TEXT }))}
      callbacks={{ copyText: vi.fn(), guardianTips }} />);
    expect(screen.getByText(TIP_TEXT)).toBeTruthy();
    // The tip adds no "Worked for" receipt of its own.
    expect(screen.queryAllByText(/Worked for/)).toHaveLength(receipts);
    const buttons = screen.getAllByRole("button", { name: "Stop these tips" });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    await act(async () => {});
    expect(post).toHaveBeenCalledWith("/api/guardian/mute", { muted: true }, expect.any(AbortSignal));
    expect(screen.getByRole("status").textContent).toBe("Tips are off. You can turn them back on in Settings.");
  });

  it("shows a generic error when muting fails", async () => {
    const guardianTips = createGuardianTipsClient({ get: vi.fn(), post: vi.fn(async () => { throw Object.assign(new Error("x"), { httpStatus: 503 }); }) });
    render(<ConversationTranscript turns={canonicalChatPresentation(transcriptWith({ id: TIP_ID, text: TIP_TEXT }))}
      callbacks={{ copyText: vi.fn(), guardianTips }} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop these tips" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't stop tips. Try again.");
  });
});
