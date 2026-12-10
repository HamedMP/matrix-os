import type { DictationCompletion } from "@matrix-os/client";
import { createListenerSet } from "../matrix-agent/listeners.js";
import type { ChatDictationView } from "./chat-dictation-fixture.js";
import type { LiveDictationRecording, openLiveDictationCapture } from "./live-dictation-capture.js";

type CaptureEvents = Pick<Parameters<typeof openLiveDictationCapture>[0], "signal" | "onTranscript" | "onLevel">;
type OpenRecording = (events: CaptureEvents) => Promise<LiveDictationRecording>;

interface Attempt {
  controller: AbortController;
  recording?: LiveDictationRecording;
  confirmed: string;
  partial?: { id: string; text: string };
  level: number;
  startedAt: number;
  finishing: boolean;
  readyText?: string;
}

const IDLE = { state: "idle" } as const;

/** Supplies the pill's preview and one asynchronous release for the initiating composer. */
export function createLiveChatDictationSource(openRecording: OpenRecording, releaseHint?: string) {
  const listeners = createListenerSet();
  let view: ChatDictationView = IDLE;
  let active: Attempt | undefined;

  function update(next: ChatDictationView) {
    if (view === next) return;
    view = next;
    listeners.notify();
  }

  function showTranscript(attempt: Attempt) {
    if (active !== attempt || !attempt.recording) return;
    const words = { confirmed: attempt.confirmed, partial: attempt.partial?.text ?? "" };
    if (attempt.finishing) update({ state: "finishing", ...words });
    else update({ state: "listening", ...words, releaseHint, level: attempt.level, elapsedMs: Date.now() - attempt.startedAt });
  }

  function reportFailure(attempt: Attempt, error: unknown) {
    if (active !== attempt) return;
    active = undefined;
    attempt.controller.abort();
    const name = error instanceof Error ? error.name : "";
    if (name === "NotAllowedError") update({ state: "denied", action: "open-settings" });
    else if (name === "AbortError") update(IDLE);
    else update({ state: "error", action: "retry" });
  }

  function settle(attempt: Attempt, result: DictationCompletion): string | null {
    if (active !== attempt) return null;
    active = undefined;
    if (result.kind === "no_speech") update({ state: "no_speech", action: "retry" });
    else if (result.kind === "failed") update({ state: "error", action: "retry" });
    else update(IDLE);
    return result.kind === "finished" ? result.text : null;
  }

  function cancel() {
    const attempt = active;
    active = undefined;
    attempt?.controller.abort();
    update(IDLE);
  }

  async function connect(attempt: Attempt) {
    try {
      const recording = await openRecording({
        signal: attempt.controller.signal,
        onTranscript(frame) {
          if (active !== attempt) return;
          if (frame.type === "transcript.provisional") {
            attempt.partial = { id: frame.segmentId, text: frame.text };
          } else {
            attempt.confirmed = `${attempt.confirmed}${attempt.confirmed ? " " : ""}${frame.text.trim()}`;
            if (attempt.partial?.id === frame.segmentId) attempt.partial = undefined;
          }
          showTranscript(attempt);
        },
        onLevel(level) { attempt.level = level; showTranscript(attempt); },
      });
      if (active !== attempt) { recording.cancel(); return; }
      attempt.recording = recording;
      attempt.startedAt = Date.now();
      showTranscript(attempt);
      const result = await recording.completed;
      if (active !== attempt || attempt.finishing) return;
      if (result.kind === "finished") {
        attempt.readyText = result.text;
        update({ state: "finishing", confirmed: result.text, partial: "", ready: true });
      } else settle(attempt, result);
    } catch (error: unknown) {
      reportFailure(attempt, error);
    }
  }

  return {
    view: () => view,
    subscribe: listeners.add,
    start() {
      if (active) return;
      active = { controller: new AbortController(), confirmed: "", level: 0, startedAt: 0, finishing: false };
      const attempt = active;
      update({ state: "opening" });
      if (active === attempt) void connect(attempt);
    },
    async release(): Promise<string | null> {
      const attempt = active;
      if (!attempt?.recording) { if (attempt) cancel(); return null; }
      if (attempt.readyText !== undefined) return settle(attempt, { kind: "finished", text: attempt.readyText });
      if (attempt.finishing) return null;
      attempt.finishing = true;
      showTranscript(attempt);
      try { return settle(attempt, await attempt.recording.finish()); }
      catch (error: unknown) { reportFailure(attempt, error); return null; }
    },
    cancel,
    dispose: cancel,
  };
}
