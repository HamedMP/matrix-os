import { CreateVoiceSessionResponseSchema, VoiceCapabilitiesSchema } from "@matrix-os/contracts/voice-session";
import type { TalkError } from "./talk-model.js";
import { VoiceTransportError, type VoiceSocketLike, type VoiceTransport } from "./talk-controller.js";

/** An older gateway has no voice routes (404): the UI says to update instead of failing. */
export function voiceErrorFromStatus(status: number | undefined): TalkError["code"] {
  if (status === 404) return "update_required";
  if (status === 429) return "session_limit_reached";
  if (status === 401 || status === 403 || status === 503) return "unavailable";
  return "provider_unavailable";
}

/**
 * The Web transport: same-origin gateway fetches with deadlines, and a socket URL the
 * renderer authenticates (browsers cannot send headers on upgrade).
 */
export function createFetchVoiceTransport({ baseUrl, socketUrl, fetchImpl = (input, init) => fetch(input, { ...init, signal: init.signal ?? AbortSignal.timeout(10_000) }), createSocket = (url) => new WebSocket(url) as unknown as VoiceSocketLike }: {
  baseUrl: string;
  socketUrl(wsPath: string, ticket: string): string | Promise<string>;
  fetchImpl?: (input: string, init: RequestInit) => Promise<Response>;
  createSocket?: (url: string) => VoiceSocketLike;
}): VoiceTransport {
  const url = (path: string) => `${baseUrl.replace(/\/+$/, "")}${path}`;
  const expectOk = (response: Response) => {
    if (!response.ok) throw new VoiceTransportError(voiceErrorFromStatus(response.status));
    return response;
  };
  return {
    async capabilities(signal) {
      const response = expectOk(await fetchImpl(url("/api/voice/capabilities"), { headers: { Accept: "application/json" }, signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) }));
      return VoiceCapabilitiesSchema.parse(await response.json());
    },
    async createSession(body, signal) {
      const response = expectOk(await fetchImpl(url("/api/voice/sessions"), {
        method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      }));
      return CreateVoiceSessionResponseSchema.parse(await response.json());
    },
    async openSocket(wsPath, ticket) {
      return createSocket(await socketUrl(wsPath, ticket));
    },
    async endSession(sessionId) {
      const response = await fetchImpl(url(`/api/voice/sessions/${encodeURIComponent(sessionId)}`), { method: "DELETE", signal: AbortSignal.timeout(10_000) });
      if (!response.ok && response.status !== 404) throw new VoiceTransportError(voiceErrorFromStatus(response.status));
    },
  };
}
