import { CreateVoiceSessionResponseSchema, VoiceCapabilitiesSchema } from "@matrix-os/contracts/voice-session";
import { VoiceTransportError, voiceErrorFromStatus, type VoiceSocketLike, type VoiceTransport } from "@matrix-os/ui/voice";
import type { ApiClient } from "../../lib/api";
import { AppError } from "../../../../shared/app-error";

function mapError(error: unknown): never {
  if (error instanceof VoiceTransportError) throw error;
  throw new VoiceTransportError(voiceErrorFromStatus(error instanceof AppError ? error.httpStatus : undefined));
}

// swarm-stub: `client.voice` from WS-2. The Electron API client carries the computer's
// auth; the socket goes through the same host and runtime selection as `/ws/terminal/events`.
export function createDesktopVoiceTransport({ api, platformHost, runtimeSlot }: { api: ApiClient; platformHost: string; runtimeSlot: string }): VoiceTransport {
  return {
    // The controller's signal carries its connect deadline and Stop; the request is abandoned with it.
    async capabilities(signal) {
      try { return VoiceCapabilitiesSchema.parse(await api.get("/api/voice/capabilities", { signal })); } catch (error: unknown) { return mapError(error); }
    },
    async createSession(body, signal) {
      try { return CreateVoiceSessionResponseSchema.parse(await api.post("/api/voice/sessions", body, { signal })); } catch (error: unknown) { return mapError(error); }
    },
    openSocket(wsPath, ticket) {
      const url = new URL(`${platformHost.replace(/\/+$/, "").replace(/^http/, "ws")}${wsPath}`);
      url.searchParams.set("ticket", ticket);
      if (runtimeSlot !== "primary") url.searchParams.set("runtime", runtimeSlot);
      return new WebSocket(url.toString()) as unknown as VoiceSocketLike;
    },
    async endSession(sessionId) {
      try { await api.delete(`/api/voice/sessions/${encodeURIComponent(sessionId)}`); } catch (error: unknown) {
        if (!(error instanceof AppError && error.httpStatus === 404)) mapError(error);
      }
    },
  };
}
