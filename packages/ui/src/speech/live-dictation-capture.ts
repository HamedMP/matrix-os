import type { createSpeechDictationClient, DictationHandle } from "@matrix-os/client";
import type { CreateDictationSessionRequest } from "@matrix-os/contracts/speech-live";
import { VOICE_SESSION_LIMITS } from "@matrix-os/contracts/voice-session";
import { startMicCapture, type MicCapture } from "../voice/audio-io.js";
import { bytesToBase64, INPUT_BYTES_PER_MS, PreRollBuffer } from "../voice/pcm.js";

type DictationClient = ReturnType<typeof createSpeechDictationClient>;
type OpenOptions = NonNullable<Parameters<DictationClient["open"]>[1]>;

export type LiveDictationRecording = Omit<DictationHandle, "sendAudio">;

/** Starts capture during the initiating gesture. The caller cancels with the initiating draft's signal. */
export async function openLiveDictationCapture({
  client, request, signal, onTranscript, onLevel, deviceId, capture = startMicCapture,
}: {
  client: DictationClient;
  request: CreateDictationSessionRequest;
  signal: AbortSignal;
  onTranscript?: OpenOptions["onTranscript"];
  onLevel?: (level: number) => void;
  deviceId?: string;
  capture?: typeof startMicCapture;
}): Promise<LiveDictationRecording> {
  signal.throwIfAborted();
  const lifetime = new AbortController();
  const preRoll = new PreRollBuffer(INPUT_BYTES_PER_MS * VOICE_SESSION_LIMITS.preRollMs);
  let microphone: MicCapture | undefined;
  let handle: DictationHandle | undefined;
  let closed = false;
  let opened = false;
  let finishing = false;
  let interrupt!: (reason: { error: unknown }) => void;
  const interrupted = new Promise<{ error: unknown }>((resolve) => { interrupt = resolve; });

  function stopMic(mic: MicCapture | undefined) {
    if (!mic) return;
    void mic.stop().catch((error: unknown) => {
      console.warn("[speech-draft] live dictation microphone cleanup failed", error instanceof Error ? error.name : "UnknownError");
    });
  }

  function stopCurrentMic() {
    const mic = microphone;
    microphone = undefined;
    stopMic(mic);
  }

  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", onAbort);
    preRoll.drain();
    stopCurrentMic();
  }

  function cancel(reason?: unknown) {
    if (closed) return;
    close();
    lifetime.abort(reason);
    interrupt({ error: lifetime.signal.reason });
  }

  function onAbort() {
    cancel(signal.reason);
  }

  function flush() {
    if (!closed && microphone && handle) {
      for (const pcm of preRoll.drain()) handle.sendAudio(bytesToBase64(pcm));
    }
  }

  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const micReady = capture({
      deviceId,
      onChunk(pcm) {
        if (closed || finishing || pcm.length === 0) return;
        if (handle && microphone) handle.sendAudio(bytesToBase64(pcm));
        else preRoll.push(pcm);
      },
      onLevel(level) { if (!closed && !finishing) onLevel?.(level); },
      onEnded() { cancel(new DOMException("Microphone disconnected", "NotReadableError")); },
    }).then((mic) => {
      if (closed) { stopMic(mic); return; }
      microphone = mic;
      if (!mic.isLive()) throw new DOMException("Microphone disconnected", "NotReadableError");
      flush();
    });
    const sessionReady = client.open(request, {
      signal: lifetime.signal,
      onTranscript(frame) { if (!closed) onTranscript?.(frame); },
    }).then((session) => {
      if (closed) {
        session.cancel();
      } else {
        handle = session;
        flush();
      }
      const completed = session.completed.then((result) => {
        if (!opened && !closed) {
          interrupt({ error: result.kind === "failed" ? result.error : new DOMException("Dictation ended during setup", "AbortError") });
        }
        close();
        return lifetime.signal.aborted ? { kind: "cancelled" } as const : result;
      });
      return { session, completed };
    });
    const ready = await Promise.race([Promise.all([micReady, sessionReady]), interrupted]);
    if ("error" in ready) throw ready.error;
    lifetime.signal.throwIfAborted();
    const [, { session, completed: serverCompletion }] = ready;
    const completed = Promise.race([serverCompletion, interrupted.then(() => ({ kind: "cancelled" }) as const)]);
    opened = true;
    return {
      completed,
      finish() {
        if (!closed && !finishing) {
          finishing = true;
          stopCurrentMic();
          void session.finish();
        }
        return completed;
      },
      cancel: () => cancel(),
    };
  } catch (error: unknown) {
    cancel(error);
    throw error;
  }
}
