import type { NativeRecord } from "./claude-native-session-jobs.js";

/** Callbacks held at once. Denying them all together must stay below the session's 16 in-flight writes. */
const MAX_HELD = 8;
/** The assistant frame follows its callback closely; Claude's own Bash hook timeout is far longer. */
const HOLD_MS = 2_000;

/** Delegated Bash callbacks waiting for the assistant frame that must prove their command. Never grants authority. */
export function createClaudeNativeHeldBash(deny: (requestId: string) => void) {
  const held = new Map<string, { toolId: string; frame: NativeRecord; timer: ReturnType<typeof setTimeout> }>(); // Max8; frame, timeout, cancel, phase end and stop remove.
  const take = (requestId: string) => {
    const item = held.get(requestId);
    if (item) { clearTimeout(item.timer); held.delete(requestId); }
    return item;
  };
  return {
    /** False when the caller must deny now: the cap is reached. */
    hold(requestId: string, toolId: string, frame: NativeRecord): boolean {
      if (held.size >= MAX_HELD) return false;
      const timer = setTimeout(() => { if (take(requestId)) deny(requestId); }, HOLD_MS); timer.unref?.();
      held.set(requestId, { toolId, frame, timer });
      return true;
    },
    /** Removes and returns the callbacks whose assistant frame has been observed; the caller re-runs every check. */
    release(observed: (toolId: string) => boolean): Array<{ requestId: string; frame: NativeRecord }> {
      return [...held].filter(([, item]) => observed(item.toolId)).map(([requestId, item]) => { take(requestId); return { requestId, frame: item.frame }; });
    },
    /** Claude withdrew the callback, so nothing is waiting for a reply. */
    cancel(requestId: unknown) { if (typeof requestId === "string") take(requestId); },
    denyAll() { for (const requestId of [...held.keys()]) { take(requestId); deny(requestId); } },
    /** The process is gone; there is no one to answer. */
    clear() { for (const requestId of [...held.keys()]) take(requestId); },
  };
}
