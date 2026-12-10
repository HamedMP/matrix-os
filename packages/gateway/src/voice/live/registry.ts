import { VOICE_SESSION_LIMITS } from "@matrix-os/contracts/voice-session";
import type { VoiceEndReason, VoiceSessionHost } from "./host.js";

export const MAX_GATEWAY_VOICE_SESSIONS = 8;
export const VOICE_SWEEP_INTERVAL_MS = 30_000;

/**
 * Live sessions on this gateway: at most 8, one talk session per owner (a new one
 * supersedes the old), swept every 30 s for idle (90 s), paused past the resume
 * window (10 min) and over-long (30 min) sessions, and drained on shutdown. Ending
 * a host removes it through `remove`.
 */
export function createVoiceSessionRegistry({ max = MAX_GATEWAY_VOICE_SESSIONS, idleMs = VOICE_SESSION_LIMITS.idleTimeoutMs, pausedMs = VOICE_SESSION_LIMITS.pauseResumableMs, maxSessionMs = VOICE_SESSION_LIMITS.maxSessionMs, now = Date.now, sweepEveryMs = VOICE_SWEEP_INTERVAL_MS }: {
  max?: number; idleMs?: number; pausedMs?: number; maxSessionMs?: number; now?: () => number; sweepEveryMs?: number;
} = {}) {
  const sessions = new Map<string, VoiceSessionHost>();
  const byOwner = new Map<string, string>();
  let closing = false;

  const sweep = () => {
    const at = now();
    for (const host of [...sessions.values()]) {
      const pausedAt = host.pausedAt();
      // A session with its own shorter length (a respondent grant) ends at that length.
      if (at - host.startedAt >= Math.min(maxSessionMs, host.maxSessionMs)) host.end("max_duration");
      // Paused (HR-5): no microphone frames arrive, so the resume window replaces the idle deadline.
      else if (pausedAt !== null) { if (at - pausedAt >= pausedMs) host.end("paused_expired"); }
      else if (at - host.lastActivity() >= idleMs) host.end("idle");
    }
  };
  const timer = setInterval(sweep, sweepEveryMs);
  timer.unref?.();

  return {
    /** Admits a new host for its owner; the owner's previous session ends as superseded first. */
    admit(create: () => VoiceSessionHost, ownerId: string): VoiceSessionHost | "session_limit_reached" | "closing" {
      if (closing) return "closing";
      const previous = byOwner.get(ownerId);
      if (previous) sessions.get(previous)?.end("superseded");
      if (sessions.size >= max) return "session_limit_reached";
      const host = create();
      sessions.set(host.sessionId, host);
      byOwner.set(ownerId, host.sessionId);
      return host;
    },
    remove(sessionId: string): void {
      const host = sessions.get(sessionId);
      if (!host) return;
      sessions.delete(sessionId);
      if (byOwner.get(host.ownerId) === sessionId) byOwner.delete(host.ownerId);
    },
    end(sessionId: string, ownerId: string, reason: VoiceEndReason): boolean {
      const host = sessions.get(sessionId);
      if (!host || host.ownerId !== ownerId) return false;
      host.end(reason);
      return true;
    },
    get: (sessionId: string): VoiceSessionHost | undefined => sessions.get(sessionId),
    sweep,
    size: () => sessions.size,
    isClosing: () => closing,
    /** Stops admitting, ends every session with server_shutdown and clears the sweep. */
    shutdown(): void {
      closing = true;
      clearInterval(timer);
      for (const host of [...sessions.values()]) host.end("server_shutdown");
      sessions.clear();
      byOwner.clear();
    },
  };
}
export type VoiceSessionRegistry = ReturnType<typeof createVoiceSessionRegistry>;
