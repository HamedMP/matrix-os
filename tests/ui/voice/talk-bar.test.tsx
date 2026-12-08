// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { TalkBar, TalkButton } from "../../../packages/ui/src/voice/TalkBar";
import { talkStore } from "../../../packages/ui/src/voice/talk-store";
import type { TalkController } from "../../../packages/ui/src/voice/talk-controller";

function controller(): TalkController & Record<string, ReturnType<typeof vi.fn>> {
  return { start: vi.fn(async () => undefined), stop: vi.fn(async () => undefined), pause: vi.fn(), resume: vi.fn(), setPersona: vi.fn(), sendText: vi.fn(), capture: vi.fn(), isActive: vi.fn(), press: vi.fn(async () => undefined), release: vi.fn(), interrupt: vi.fn() } as never;
}

afterEach(() => { cleanup(); act(() => talkStore.dispatch({ type: "close" })); });

describe("TalkBar", () => {
  it("renders nothing until talk opens, then the listening state with captions", () => {
    const control = controller();
    render(<TalkBar controller={control} zIndex={665} />);
    expect(screen.queryByTestId("talk-bar")).toBeNull();
    act(() => {
      talkStore.dispatch({ type: "open", turnMode: "hands_free" });
      talkStore.dispatch({ type: "session", sessionId: "vs_a", epoch: 1 });
    });
    expect(screen.getByRole("status")).toHaveTextContent("Connecting…");
    act(() => {
      talkStore.dispatch({ type: "frame", frame: { type: "ready", epoch: 1, seq: 1, sessionId: "vs_a", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 } });
      talkStore.dispatch({ type: "frame", frame: { type: "transcript.provisional", epoch: 1, seq: 2, turnId: "vturn_1", text: "plan my" } });
    });
    expect(screen.getByRole("status")).toHaveTextContent("Listening");
    expect(screen.getByText("plan my").closest("li")).toHaveAttribute("data-provisional", "true");
    expect(screen.getByText("Speak any time to interrupt")).toBeInTheDocument();
    expect(screen.getByTestId("talk-bar")).toHaveStyle({ zIndex: "665" });
    // Spoken captions never enter session replay.
    expect(screen.getByTestId("talk-bar")).toHaveClass("ph-no-capture");
  });

  it("shows the voice on the shared picker, pauses and ends", () => {
    const control = controller();
    render(<TalkBar controller={control} zIndex={665} />);
    act(() => { talkStore.dispatch({ type: "open", turnMode: "hands_free" }); });
    expect(screen.getByRole("combobox", { name: "Voice" })).toHaveTextContent("Juniper");
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(control.pause).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "End talk" }));
    expect(control.stop).toHaveBeenCalled();
  });

  it("offers Try again on a retryable failure", () => {
    const control = controller();
    render(<TalkBar controller={control} zIndex={665} />);
    act(() => { talkStore.dispatch({ type: "fail", error: { code: "provider_unavailable", message: "Voice couldn't connect. Try again.", retryable: true } }); });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(control.start).toHaveBeenCalledWith(undefined, "juniper");
  });

  it("the titlebar mic presses on pointer down and releases on pointer up (tap or hold)", () => {
    const control = controller();
    render(<TalkButton controller={control} />);
    const mic = screen.getByRole("button", { name: "Talk to Matrix" });
    fireEvent.pointerDown(mic, { button: 0 });
    expect(control.press).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(mic);
    expect(control.release).toHaveBeenCalledTimes(1);
    act(() => { talkStore.dispatch({ type: "open", turnMode: "hands_free" }); });
    expect(screen.getByRole("button", { name: "End talk", pressed: true })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("button", { name: "End talk", pressed: true }), { key: "Enter" });
    expect(control.press).toHaveBeenCalledTimes(2);
  });

  it("starts talk from an assistive-technology click, and a pointer press starts it once", () => {
    const controller = { press: vi.fn(async () => undefined), release: vi.fn() };
    render(<TalkButton controller={controller as unknown as TalkController} />);
    const button = screen.getByRole("button", { name: "Talk to Matrix" });
    fireEvent.click(button);
    expect(controller.press).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(button, { button: 0 });
    fireEvent.pointerUp(button);
    fireEvent.click(button, { detail: 1 });
    expect(controller.press).toHaveBeenCalledTimes(2);
  });

  it("ends a held turn when focus leaves the talk button mid-hold", async () => {
    const controller = { press: vi.fn(async () => undefined), release: vi.fn() };
    render(<TalkButton controller={controller as unknown as TalkController} />);
    const button = screen.getByRole("button", { name: "Talk to Matrix" });
    fireEvent.keyDown(button, { key: " " });
    fireEvent.blur(button);
    expect(controller.release).toHaveBeenCalledTimes(1);
  });
});
