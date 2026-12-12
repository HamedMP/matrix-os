/**
 * Client VAD for barge-in (TK-5): fires once the owner has spoken for 120 ms while
 * a reply plays, so a cough or a click does not cut the reply.
 */
export const BARGE_IN_MIN_VOICED_MS = 120;
export const BARGE_IN_LEVEL = 0.035;

export function createBargeInDetector({ minVoicedMs = BARGE_IN_MIN_VOICED_MS, level = BARGE_IN_LEVEL }: { minVoicedMs?: number; level?: number } = {}) {
  let voicedMs = 0;
  return {
    /** Feed one capture chunk; true exactly when this chunk crosses the threshold. */
    feed(chunkLevel: number, chunkMs: number, replyPlaying: boolean): boolean {
      if (!replyPlaying) { voicedMs = 0; return false; }
      if (chunkLevel < level) { voicedMs = 0; return false; }
      const before = voicedMs;
      voicedMs += chunkMs;
      return before < minVoicedMs && voicedMs >= minVoicedMs;
    },
    reset() { voicedMs = 0; },
  };
}
