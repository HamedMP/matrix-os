import {
  CreateDictationSessionRequestSchema,
  CreateDictationSessionResponseSchema,
  DictationClientFrameSchema,
  DictationServerFrameSchema,
  isDictationStreamFrameWithinLimit,
  type CreateDictationSessionRequest,
  type DictationClientFrame,
  type DictationServerFrame,
} from "@matrix-os/contracts/speech-live";
import { VOICE_SESSION_LIMITS, type SafeVoiceErrorCode } from "@matrix-os/contracts/voice-session";
import { MatrixClientError } from "../errors.js";

type DictationTranscript = Extract<DictationServerFrame, { type: "transcript.provisional" | "transcript.final" }>;
type DictationSocket = Pick<WebSocket, "readyState" | "bufferedAmount" | "send" | "close">
  & Pick<EventTarget, "addEventListener" | "removeEventListener">;

export type DictationCompletion =
  | { kind: "finished"; text: string }
  | { kind: "no_speech" | "cancelled" }
  | { kind: "failed"; error: MatrixClientError };

export interface DictationHandle {
  sendAudio(base64Pcm: string): void;
  /** Stops accepting audio and waits for the server to finish the transcript. */
  finish(): Promise<DictationCompletion>;
  cancel(): void;
  readonly completed: Promise<DictationCompletion>;
}

export interface SpeechDictationTransport {
  /** The host authenticates the ticket request and the socket upgrade for the same computer. */
  createSession(input: CreateDictationSessionRequest, signal: AbortSignal): Promise<unknown>;
  socketUrl(path: string, ticket: string, signal: AbortSignal): Promise<string>;
  createSocket?(url: string): DictationSocket;
}

const SOCKET_OPEN = 1;
const SOCKET_CLOSING = 2;
const MAX_TRANSCRIPT_CHARS = 32_000;
const FINISH_TIMEOUT_MS = 8_000;

function fromVoiceError(code: SafeVoiceErrorCode): MatrixClientError {
  if (code === "session_limit_reached") return new MatrixClientError("busy");
  if (code === "timeout") return new MatrixClientError("timeout");
  return new MatrixClientError("unavailable");
}

export function createSpeechDictationClient(transport: SpeechDictationTransport) {
  return {
    async open(input: CreateDictationSessionRequest, options: {
      signal?: AbortSignal;
      onTranscript?: (frame: DictationTranscript) => void;
    } = {}): Promise<DictationHandle> {
      const request = CreateDictationSessionRequestSchema.safeParse(input);
      if (!request.success) throw new MatrixClientError("invalid_request");
      options.signal?.throwIfAborted();

      let resolveOpen!: (handle: DictationHandle) => void;
      let rejectOpen!: (reason: unknown) => void;
      let resolveCompletion!: (result: DictationCompletion) => void;
      const opened = new Promise<DictationHandle>((resolve, reject) => {
        resolveOpen = resolve;
        rejectOpen = reject;
      });
      const completed = new Promise<DictationCompletion>((resolve) => { resolveCompletion = resolve; });
      const setup = new AbortController();
      const connectTimer = setTimeout(() => fail(new MatrixClientError("timeout")), VOICE_SESSION_LIMITS.connectTimeoutMs);
      let finishTimer: ReturnType<typeof setTimeout> | undefined;
      let socket: DictationSocket | undefined;
      let closed = false;
      let finishing = false;
      let epoch: number | undefined;
      let received = -1;
      let sent = 0;
      let transcriptChars = 0;
      const finalized = new Map<string, string>();

      function settle(result: DictationCompletion) {
        if (closed) return;
        closed = true;
        clearTimeout(connectTimer);
        clearTimeout(finishTimer);
        setup.abort();
        options.signal?.removeEventListener("abort", cancel);
        if (socket && socket.readyState < SOCKET_CLOSING) socket.close();
        finalized.clear();
        resolveCompletion(result);
        if (epoch === undefined) {
          rejectOpen(result.kind === "failed" ? result.error : options.signal?.reason ?? new MatrixClientError("unavailable"));
        }
      }

      function fail(error: unknown) {
        settle({ kind: "failed", error: error instanceof MatrixClientError ? error : new MatrixClientError("unavailable") });
      }

      function send(frame: DictationClientFrame) {
        if (socket?.readyState !== SOCKET_OPEN) throw new MatrixClientError("offline");
        const parsed = DictationClientFrameSchema.safeParse(frame);
        if (!parsed.success) throw new MatrixClientError("invalid_request");
        const text = JSON.stringify(parsed.data);
        if (!isDictationStreamFrameWithinLimit(text) || socket.bufferedAmount + text.length > VOICE_SESSION_LIMITS.maxOutboundQueueBytes) {
          throw new MatrixClientError("too_large");
        }
        socket.send(text);
      }

      function cancel() {
        if (closed) return;
        try {
          if (socket?.readyState === SOCKET_OPEN) send({ type: "cancel" });
        } catch (error: unknown) {
          console.debug("[matrix-client] dictation cancel frame could not be sent", error instanceof Error ? error.name : "UnknownError");
        } finally {
          settle({ kind: "cancelled" });
        }
      }

      const handle: DictationHandle = {
        sendAudio(base64Pcm) {
          if (closed || finishing) return;
          try { send({ type: "audio", seq: ++sent, data: base64Pcm }); }
          catch (error: unknown) { fail(error); }
        },
        finish() {
          if (closed || finishing) return completed;
          finishing = true;
          finishTimer = setTimeout(() => fail(new MatrixClientError("timeout")), FINISH_TIMEOUT_MS);
          try { send({ type: "finish" }); }
          catch (error: unknown) { fail(error); }
          return completed;
        },
        cancel,
        completed,
      };

      function onOpen() {
        try { send({ type: "start", input: { codec: "pcm_s16le", sampleRateHz: 16000 } }); }
        catch (error: unknown) { fail(error); }
      }

      function onDisconnect() {
        fail(new MatrixClientError("offline"));
      }

      function onMessage(event: Event) {
        if (closed) return;
        try {
          const { data } = event as MessageEvent<unknown>;
          if (typeof data !== "string") throw new MatrixClientError("unavailable");
          if (!isDictationStreamFrameWithinLimit(data)) throw new MatrixClientError("too_large");
          const frame = DictationServerFrameSchema.parse(JSON.parse(data));
          if (epoch === undefined) {
            if (frame.type === "error") throw fromVoiceError(frame.code);
            if (frame.type !== "ready") throw new MatrixClientError("unavailable");
            epoch = frame.epoch;
            received = frame.seq;
            clearTimeout(connectTimer);
            resolveOpen(handle);
            return;
          }
          if (frame.epoch !== epoch || frame.seq <= received) return;
          received = frame.seq;
          switch (frame.type) {
            case "transcript.provisional":
            case "transcript.final":
              if (finalized.has(frame.segmentId)) return;
              if (frame.type === "transcript.final") {
                transcriptChars += frame.text.length + 1;
                if (transcriptChars > MAX_TRANSCRIPT_CHARS || finalized.size >= VOICE_SESSION_LIMITS.maxCaptionSegments) {
                  throw new MatrixClientError("too_large");
                }
                finalized.set(frame.segmentId, frame.text.trim());
              }
              options.onTranscript?.(frame);
              return;
            case "ended":
              if (frame.reason === "cancelled") settle({ kind: "cancelled" });
              else if (frame.reason === "no_speech") settle({ kind: "no_speech" });
              else if (frame.reason === "finished" || frame.reason === "max_duration") {
                const text = [...finalized.values()].join(" ");
                settle(text ? { kind: "finished", text } : { kind: "no_speech" });
              } else fail(new MatrixClientError("unavailable"));
              return;
            case "error":
              fail(fromVoiceError(frame.code));
              return;
            case "ready":
              throw new MatrixClientError("unavailable");
          }
        } catch (error: unknown) {
          fail(error);
        }
      }

      options.signal?.addEventListener("abort", cancel, { once: true });
      void (async () => {
        try {
          const ticket = CreateDictationSessionResponseSchema.parse(await transport.createSession(request.data, setup.signal));
          if (closed) return;
          const url = await transport.socketUrl(ticket.wsPath, ticket.ticket, setup.signal);
          if (closed) return;
          socket = transport.createSocket ? transport.createSocket(url) : new WebSocket(url);
          const signal = setup.signal;
          socket.addEventListener("open", onOpen, { once: true, signal });
          socket.addEventListener("message", onMessage, { signal });
          socket.addEventListener("error", onDisconnect, { signal });
          socket.addEventListener("close", onDisconnect, { signal });
        } catch (error: unknown) {
          fail(error);
        }
      })();
      return opened;
    },
  };
}
