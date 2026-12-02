import type { AppOsTerminal } from "./dispatch.js";

const READY_TIMEOUT_MS = 1_000;

/**
 * Whether the terminal runtime answers right now, within a second. Requests
 * that come while one is open share it, so a hung runtime is asked once.
 */
export function createTerminalReadiness(terminal: AppOsTerminal | null, timeoutMs = READY_TIMEOUT_MS): () => Promise<boolean> {
  if (!terminal) return async () => false;
  let asked: Promise<boolean> | null = null;
  return async () => {
    asked ??= terminal.listWorkspaces().then(() => true, (error: unknown) => {
      console.warn("[app-os] terminal runtime not reachable", error instanceof Error ? error.name : "UnknownError");
      return false;
    }).finally(() => { asked = null; });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); });
    try { return await Promise.race([asked, late]); }
    finally { clearTimeout(timer); }
  };
}
