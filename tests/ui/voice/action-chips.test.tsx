// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { VoiceServerFrame } from "@matrix-os/contracts/voice-session";
import { TalkBar } from "../../../packages/ui/src/voice/TalkBar";
import { talkStore } from "../../../packages/ui/src/voice/talk-store";
import { INITIAL_TALK_STATE, reduceTalk } from "../../../packages/ui/src/voice/talk-model";
import type { TalkController } from "../../../packages/ui/src/voice/talk-controller";

afterEach(() => { cleanup(); vi.useRealTimers(); act(() => talkStore.dispatch({ type: "close" })); });

let seq = 0;
function frame(partial: Record<string, unknown>): VoiceServerFrame { seq += 1; return { epoch: 1, seq, ...partial } as VoiceServerFrame; }
function openSession() {
  talkStore.dispatch({ type: "open", turnMode: "hands_free" });
  talkStore.dispatch({ type: "session", sessionId: "vs_a", epoch: 1 });
  seq = 0;
}

describe("acting while talking (24.3)", () => {
  it("turns a started chip done only on its tool result; speech saying done makes no chip", () => {
    let state = reduceTalk(reduceTalk(INITIAL_TALK_STATE, { type: "open", turnMode: "hands_free" }), { type: "session", sessionId: "vs_a", epoch: 1 });
    state = reduceTalk(state, { type: "frame", frame: { type: "response.segment", epoch: 1, seq: 1, responseId: "vresp_1", text: "Done! I opened the terminal.", final: true } });
    expect(state.chips).toEqual([]);
    state = reduceTalk(state, { type: "frame", frame: { type: "action.chip", epoch: 1, seq: 2, chipId: "vchip_t", status: "started", label: "Started bun run test", computer: "build-server" } });
    state = reduceTalk(state, { type: "frame", frame: { type: "action.chip", epoch: 1, seq: 3, chipId: "vchip_t", status: "done", label: "Ran bun run test", computer: "build-server" } });
    expect(state.chips).toEqual([{ chipId: "vchip_t", status: "done", label: "Ran bun run test", computer: "build-server" }]);
  });

  it("shows the card naming the action and computer; a tap answers it once", () => {
    const answerConfirmation = vi.fn();
    render(<TalkBar controller={{ answerConfirmation } as unknown as TalkController} zIndex={665} />);
    act(() => {
      openSession();
      talkStore.dispatch({ type: "frame", frame: frame({ type: "confirmation.request", confirmationId: "vconf_1", label: "Delete branch race/opencode?", computer: "build-server", destructive: true, actionLabel: "Delete branch", expiresInMs: 30000 }) });
    });
    expect(screen.getByRole("dialog", { name: "Delete branch race/opencode on build-server?" })).toBeInTheDocument();
    expect(screen.getByText("Say “yes” or “cancel”, or tap.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete branch" }));
    expect(answerConfirmation).toHaveBeenCalledWith("vconf_1", "approve");
    act(() => { talkStore.dispatch({ type: "frame", frame: frame({ type: "confirmation.resolved", confirmationId: "vconf_1", outcome: "already_answered", source: "tap" }) }); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Already answered.")).toBeInTheDocument();
  });

  it("falls back to the inbox after 30 s, and keeps the card when a tap is still needed", () => {
    vi.useFakeTimers();
    render(<TalkBar controller={{ answerConfirmation: vi.fn() } as unknown as TalkController} zIndex={665} />);
    act(() => {
      openSession();
      talkStore.dispatch({ type: "frame", frame: frame({ type: "confirmation.request", confirmationId: "vconf_2", label: "Force-push main?", destructive: true, expiresInMs: 30000 }) });
      talkStore.dispatch({ type: "frame", frame: frame({ type: "confirmation.resolved", confirmationId: "vconf_2", outcome: "needs_tap", source: "voice" }) });
    });
    expect(screen.getByRole("dialog")).toHaveTextContent("Tap to confirm this one.");
    expect(screen.getByRole("button", { name: "Confirm" })).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(30_001); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("No answer in 30 seconds. It's waiting in your inbox.")).toBeInTheDocument();
  });
});
