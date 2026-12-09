// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { TicketedTalkSurface } from "../../../packages/ui/src/voice/TicketedTalkSurface";
import type { TalkAudio, VoiceSocketLike, VoiceTransport } from "../../../packages/ui/src/voice/talk-controller";

afterEach(cleanup);

class Socket implements VoiceSocketLike {
  readyState = 0; sent: Array<Record<string, unknown>> = [];
  onopen: VoiceSocketLike["onopen"] = null; onmessage: VoiceSocketLike["onmessage"] = null; onclose: VoiceSocketLike["onclose"] = null; onerror: VoiceSocketLike["onerror"] = null;
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
}

describe("TicketedTalkSurface (WS-12 Discover voice)", () => {
  it("joins with Discover's ticket, reports connected at ready, and closes once when stopped", async () => {
    const socket = new Socket();
    const transport: VoiceTransport = { capabilities: vi.fn(), createSession: vi.fn(), openSocket: vi.fn(() => socket), endSession: vi.fn(async () => undefined) };
    const audio: TalkAudio = { startMic: vi.fn(async () => ({ isLive: () => true, stop: vi.fn(async () => undefined) })), createPlayback: () => ({ enqueue: vi.fn(), playedMs: () => 0, isPlaying: () => false, flush: vi.fn(), close: vi.fn(async () => undefined) }) };
    const onConnected = vi.fn();
    const onClose = vi.fn();
    render(<TicketedTalkSurface open={{ voiceSessionId: "vs_disc", ticket: "t".repeat(43), wsPath: "/ws/voice/session", epoch: 1, question: "What does a normal week look like?" }}
      onConnected={onConnected} onClose={onClose} transport={transport} audio={audio} surface="web_desktop" />);
    expect(screen.getByText("What does a normal week look like?")).toBeInTheDocument();
    await waitFor(() => expect(transport.openSocket).toHaveBeenCalledWith("/ws/voice/session", "t".repeat(43)));
    expect(transport.createSession).not.toHaveBeenCalled();
    act(() => { socket.readyState = 1; socket.onopen?.({}); });
    // The adapter's early "listening" is not the accepted session yet.
    act(() => { socket.onmessage?.({ data: JSON.stringify({ type: "state", epoch: 1, seq: 1, state: "listening" }) }); });
    expect(onConnected).not.toHaveBeenCalled();
    act(() => { socket.onmessage?.({ data: JSON.stringify({ type: "ready", epoch: 1, seq: 2, sessionId: "vs_disc", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 }) }); });
    expect(onConnected).toHaveBeenCalledTimes(1);
    act(() => { socket.onmessage?.({ data: JSON.stringify({ type: "noted", epoch: 1, seq: 3, noteId: "n1", text: "Sam", detail: "housemate" }) }); });
    expect(screen.getByRole("list", { name: "Noted" })).toHaveTextContent("Samhousemate");
    fireEvent.click(screen.getByRole("button", { name: "End talk" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledWith("stopped"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("still joins when the microphone is denied and lets the respondent type the answer", async () => {
    const socket = new Socket();
    const transport: VoiceTransport = { capabilities: vi.fn(), createSession: vi.fn(), openSocket: vi.fn(() => socket), endSession: vi.fn(async () => undefined) };
    const audio: TalkAudio = {
      startMic: vi.fn(async () => { throw Object.assign(new Error("denied"), { name: "NotAllowedError" }); }),
      createPlayback: () => ({ enqueue: vi.fn(), playedMs: () => 0, isPlaying: () => false, flush: vi.fn(), close: vi.fn(async () => undefined) }),
    };
    const onConnected = vi.fn();
    render(<TicketedTalkSurface open={{ voiceSessionId: "vs_disc", ticket: "t".repeat(43), wsPath: "/ws/voice/session", epoch: 1, question: "Who do you live with?" }}
      onConnected={onConnected} onClose={vi.fn()} transport={transport} audio={audio} surface="web_desktop" />);
    await waitFor(() => expect(transport.openSocket).toHaveBeenCalled());
    act(() => { socket.readyState = 1; socket.onopen?.({}); });
    // Before ready nothing is accepted: the answer would be dropped or end the session.
    expect(screen.getByText(/Microphone is off/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Type your answer" }), { target: { value: "too early" } });
    expect(screen.getByRole("button", { name: "Send answer" })).toBeDisabled();
    act(() => { socket.onmessage?.({ data: JSON.stringify({ type: "ready", epoch: 1, seq: 1, sessionId: "vs_disc", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 }) }); });
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "Type your answer" })).toHaveValue("too early");
    fireEvent.change(screen.getByRole("textbox", { name: "Type your answer" }), { target: { value: "My partner and a cat" } });
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    expect(socket.sent).toContainEqual(expect.objectContaining({ type: "text_input", text: "My partner and a cat" }));
    // Kept until the gateway accepts it (it echoes the answer as the respondent's final transcript).
    expect(screen.getByRole("textbox", { name: "Type your answer" })).toHaveValue("My partner and a cat");
    act(() => { socket.onmessage?.({ data: JSON.stringify({ type: "transcript.final", epoch: 1, seq: 2, turnId: "vturn_typed1", text: "My partner and a cat" }) }); });
    expect(screen.getByRole("textbox", { name: "Type your answer" })).toHaveValue("");
  });

  it("hands an unaccepted typed answer back to Discover when the session fails", async () => {
    const socket = new Socket();
    const transport: VoiceTransport = { capabilities: vi.fn(), createSession: vi.fn(), openSocket: vi.fn(() => socket), endSession: vi.fn(async () => undefined) };
    const audio: TalkAudio = {
      startMic: vi.fn(async () => { throw Object.assign(new Error("denied"), { name: "NotAllowedError" }); }),
      createPlayback: () => ({ enqueue: vi.fn(), playedMs: () => 0, isPlaying: () => false, flush: vi.fn(), close: vi.fn(async () => undefined) }),
    };
    const onClose = vi.fn();
    render(<TicketedTalkSurface open={{ voiceSessionId: "vs_disc", ticket: "t".repeat(43), wsPath: "/ws/voice/session", epoch: 1 }}
      onConnected={vi.fn()} onClose={onClose} transport={transport} audio={audio} surface="web_desktop" />);
    await waitFor(() => expect(transport.openSocket).toHaveBeenCalled());
    act(() => { socket.readyState = 1; socket.onopen?.({}); });
    act(() => { socket.onmessage?.({ data: JSON.stringify({ type: "ready", epoch: 1, seq: 1, sessionId: "vs_disc", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 }) }); });
    fireEvent.change(screen.getByRole("textbox", { name: "Type your answer" }), { target: { value: "Two kids" } });
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    act(() => { socket.readyState = 3; socket.onclose?.({}); });
    await waitFor(() => expect(onClose).toHaveBeenCalledWith("failed", { unsentAnswer: "Two kids" }));
  });
});
