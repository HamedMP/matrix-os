// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { VoiceHello } from "../../../packages/ui/src/voice/VoiceHello";
import { NotedChips } from "../../../packages/ui/src/voice/NotedChips";
import { voicePrivacyLine } from "../../../packages/ui/src/voice/privacy-line";
import { reduceTalk, INITIAL_TALK_STATE } from "../../../packages/ui/src/voice/talk-model";
import { productColors } from "@matrix-os/brand/tokens";

function hexToRgb(hex: string): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
}

afterEach(cleanup);

describe("voice kit for Her onboarding", () => {
  it("draws the waveform in brand greens, light and dark", () => {
    const { container, rerender } = render(<VoiceHello body="x" outputLevel={0.4} audioLocality="cloud" onStartTalking={vi.fn()} onTypeInstead={vi.fn()} />);
    const bar = () => container.querySelector(".matrix-voice-hello span[style]") as HTMLElement;
    expect(bar().style.background).toBe(hexToRgb(productColors.green));
    rerender(<VoiceHello body="x" outputLevel={0.4} audioLocality="cloud" theme="dark" onStartTalking={vi.fn()} onTypeInstead={vi.fn()} />);
    expect(bar().style.background).toBe(hexToRgb(productColors.greenLight));
  });

  it("only claims on-device when the engine is on-device", () => {
    expect(voicePrivacyLine("on_device")).toContain("on your computer");
    expect(voicePrivacyLine("cloud")).not.toContain("on your computer");
    expect(voicePrivacyLine("cloud")).toContain("Matrix keeps no audio");
  });

  it("renders C1 in light and dark with Start talking and Type instead", () => {
    const start = vi.fn();
    const type = vi.fn();
    const { rerender } = render(<VoiceHello body="Tell me how your life works." outputLevel={0.4} audioLocality="cloud" onStartTalking={start} onTypeInstead={type} />);
    expect(screen.getByRole("heading", { name: "Hi, I'm Matrix." })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start talking" }));
    fireEvent.click(screen.getByRole("button", { name: "Type instead" }));
    expect(start).toHaveBeenCalledTimes(1);
    expect(type).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/in the cloud/)).toBeInTheDocument();
    rerender(<VoiceHello body="x" outputLevel={0} audioLocality="on_device" theme="dark" onStartTalking={start} onTypeInstead={type} />);
    expect(screen.getByRole("region", { name: "Hi, I'm Matrix." })).toHaveAttribute("data-theme", "dark");
  });

  it("shows noted chips from the session and lets them be corrected", () => {
    let state = reduceTalk(reduceTalk(INITIAL_TALK_STATE, { type: "open", turnMode: "hands_free" }), { type: "session", sessionId: "vs_a", epoch: 1 });
    state = reduceTalk(state, { type: "frame", frame: { type: "noted", epoch: 1, seq: 1, noteId: "sam", text: "Sam", detail: "housemate" } });
    state = reduceTalk(state, { type: "frame", frame: { type: "noted", epoch: 1, seq: 2, noteId: "sam", text: "Sam", detail: "partner" } });
    expect(state.notes).toEqual([{ noteId: "sam", text: "Sam", detail: "partner" }]);
    const remove = vi.fn();
    render(<NotedChips notes={state.notes} onRemove={remove} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove Sam" }));
    expect(remove).toHaveBeenCalledWith("sam");
  });
});
