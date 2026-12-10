import { RUNTIME_WAKE_ATTEMPT_TIMEOUT_MS } from "@matrix-os/contracts/runtime-lifecycle";

import { fetchTerminalSessions, fetchThreadTerminalSession } from "@/lib/requests";
import type { RequestToken } from "@/lib/requests/http";

/** A thread is openable here only if its tab is in the phone's terminal list. */
export async function findNotificationTerminal(
  token: RequestToken, url: string, threadId: string, isCurrent: () => boolean, signal?: AbortSignal,
): Promise<string | null> {
  const terminal = await fetchThreadTerminalSession(token, url, threadId, RUNTIME_WAKE_ATTEMPT_TIMEOUT_MS, signal);
  if (!terminal || !isCurrent()) return null;
  // A chat's own terminal attaches only with that chat's context.
  const listed = (await fetchTerminalSessions(token, url, signal)).some((tab) => tab.id === terminal);
  return listed && isCurrent() ? terminal : null;
}
