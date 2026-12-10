// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { BrainOnboardingState } from "@matrix-os/contracts/brain";
import { afterEach, expect, it, vi } from "vitest";
import { LifeInterview } from "../../../packages/ui/src/brain-onboarding/LifeInterview.js";
import { useHerVoice } from "../../../packages/ui/src/brain-onboarding/use-her-voice.js";
import type { VoiceSocketLike, VoiceTransport } from "../../../packages/ui/src/voice/talk-controller.js";
import { useTalkHost } from "../../../packages/ui/src/voice/use-talk-host.js";

vi.mock("../../../packages/ui/src/voice/audio-io.js", () => ({
  startMicCapture: async () => ({ isLive: () => true, stop: async () => undefined }),
  createReplyPlayback: () => ({ enqueue() {}, playedMs: () => 0, isPlaying: () => false, flush() {}, close: async () => undefined }),
}));

HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
HTMLDialogElement.prototype.close ??= function () { this.open = false; };

const session: BrainOnboardingState = {
  id: "11111111-1111-4111-8111-111111111111", stage: "life", revision: 1,
  noted: [{ id: "person-sam", kind: "person", label: "Sam", detail: "housemate" }],
  transcript: [], notedBy: { kind: "local_rules", label: "On your computer" },
  startedAt: "2026-12-11T00:00:00Z", expiresAt: "2026-12-12T00:00:00Z",
};

afterEach(cleanup);

it("shows the connection phase before it presents any live transcript", () => {
  const props = { session, busy: false, onAnswer: vi.fn(), onNoted: vi.fn(), onDone: vi.fn() };
  const voice = { talking: true, phase: "connecting" as const, label: "Connecting…", caption: null, error: null, onStart: vi.fn(), onStop: vi.fn() };
  const { rerender } = render(<LifeInterview {...props} voice={voice} />);
  expect(screen.getByRole("status")).toHaveTextContent("Connecting…");
  expect(screen.queryByText("You · live")).not.toBeInTheDocument();
  expect(screen.queryByText(/Listening/)).not.toBeInTheDocument();

  rerender(<LifeInterview {...props} voice={{ ...voice, phase: "listening", label: "Listening", caption: { text: "I live with Sam.", provisional: true } }} />);
  expect(screen.getByRole("status")).toHaveTextContent("Listening");
  expect(screen.getByText("I live with Sam.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Remove Sam" })).toBeVisible();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});

it("keeps the typed draft through listening and stops voice when switching back to typing", () => {
  const props = { session, busy: false, onAnswer: vi.fn(), onNoted: vi.fn(), onDone: vi.fn() };
  const onStop = vi.fn();
  const voice = { talking: false, phase: "idle" as const, label: "", caption: null, error: null, onStart: vi.fn(), onStop };
  const { rerender } = render(<LifeInterview {...props} voice={voice} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "I work at a studio." } });
  rerender(<LifeInterview {...props} voice={{ ...voice, talking: true, phase: "listening", label: "Listening" }} />);
  fireEvent.click(screen.getByRole("button", { name: "Type instead" }));
  fireEvent.click(screen.getByRole("button", { name: "Stop and type" }));
  expect(onStop).toHaveBeenCalledOnce();
  rerender(<LifeInterview {...props} busy voice={voice} />);
  expect(screen.getByRole("textbox")).toBeDisabled();
  rerender(<LifeInterview {...props} voice={voice} />);
  expect(screen.getByRole("textbox")).toHaveValue("I work at a studio.");
  expect(screen.getByRole("textbox")).toHaveFocus();
});


it("protects a buffered spoken answer when a previous answer already produced Noted items", () => {
  const onDone = vi.fn();
  const onStop = vi.fn();
  const previous = { ...session, transcript: [{ role: "person" as const, text: "I live with Sam.", at: session.startedAt }] };
  const voice = { talking: true, phase: "listening" as const, label: "Listening", caption: { text: "Maya and I are going to Lisbon.", provisional: false }, error: null, onStart: vi.fn(), onStop };
  render(<LifeInterview session={previous} voice={voice} busy={false} onAnswer={vi.fn()} onNoted={vi.fn()} onDone={onDone} />);

  expect(screen.getByText(/say “that’s it” to submit your answer/i)).toBeVisible();
  expect(screen.queryByRole("button", { name: /that's it|continue/i })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Type instead" }));
  expect(screen.getByRole("dialog", { name: "Switch to typing?" })).toBeVisible();
  expect(onStop).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Keep talking" }));
  expect(screen.getByText("Maya and I are going to Lisbon.")).toBeVisible();
  expect(onDone).not.toHaveBeenCalled();
});

function setupVoiceHost() {
  const client = { voice: vi.fn(async () => ({ available: true, briefId: "her-onboarding" })) };
  const socket: VoiceSocketLike = { readyState: 1, send: vi.fn(), close: vi.fn(), onopen: null, onmessage: null, onclose: null, onerror: null };
  const transport: VoiceTransport = {
    capabilities: vi.fn(),
    createSession: vi.fn(async () => ({ sessionId: "vs_fixture", epoch: 1, ticket: "t".repeat(43), wsPath: "/ws/voice/session" as const,
      limits: { maxSessionMs: 1000, idleTimeoutMs: 1000, maxFrameBytes: 65_536, preRollMs: 3000 } })),
    openSocket: () => socket,
    endSession: vi.fn(async () => undefined),
  };
  const refresh = vi.fn(async () => undefined);
  const hook = renderHook(() => ({ controller: useTalkHost({ transport, surface: "electron_studio" }), voice: useHerVoice(client, refresh) }));
  return { ...hook, socket, transport };
}

it("keeps ordinary Talk out of Her and leaves it open when Her stops", async () => {
  const { result, socket, transport } = setupVoiceHost();
  await waitFor(() => expect(result.current.voice.available).toBe(true));
  await act(async () => {
    await result.current.controller.start();
    socket.onmessage?.({ data: JSON.stringify({ type: "ready", epoch: 1, seq: 1, sessionId: "vs_fixture", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 }) });
    socket.onmessage?.({ data: JSON.stringify({ type: "transcript.provisional", epoch: 1, seq: 2, turnId: "vturn_other", text: "Ordinary Talk input" }) });
  });

  expect(result.current.controller.isActive()).toBe(true);
  expect(result.current.voice).toMatchObject({ talking: false, caption: null, locality: null });
  render(<LifeInterview session={session} busy={false} voice={result.current.voice} onAnswer={vi.fn()} onNoted={vi.fn()} onDone={vi.fn()} />);
  expect(screen.getByRole("textbox")).toBeEnabled();
  expect(screen.queryByText("Ordinary Talk input")).not.toBeInTheDocument();
  await act(() => result.current.voice.stop());
  expect(result.current.controller.isActive()).toBe(true);
  expect(transport.endSession).not.toHaveBeenCalled();
  await act(() => result.current.controller.stop());
  await act(() => result.current.voice.start());
  expect(result.current.voice.talking).toBe(true);
  expect(transport.createSession).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "interview", briefId: "her-onboarding" }), expect.any(AbortSignal));
});


it.each(["error", "ended"] as const)("restarts the same Her interview after its own %s state", async (terminal) => {
  const { result, socket, transport } = setupVoiceHost();
  if (terminal === "error") vi.mocked(transport.createSession).mockRejectedValueOnce(new Error("synthetic admission failure"));
  await waitFor(() => expect(result.current.voice.available).toBe(true));
  await act(() => result.current.voice.start());
  if (terminal === "ended") {
    act(() => socket.onmessage?.({ data: JSON.stringify({ type: "ended", epoch: 1, seq: 1, reason: "idle" }) }));
  }
  expect(result.current.voice).toMatchObject({ available: true, phase: terminal, talking: false });
  expect(result.current.controller.isActive()).toBe(true);

  await act(() => result.current.voice.start());

  expect(transport.createSession).toHaveBeenCalledTimes(2);
  expect(transport.createSession).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "interview", briefId: "her-onboarding" }), expect.any(AbortSignal));
  expect(result.current.voice).toMatchObject({ available: true, phase: "connecting", talking: true });
});
