import type { StudioSession } from "@/lib/studio/model";
import { isSafeSessionId } from "@/lib/terminal-state";

/** The Studio v2 session view for one session on one computer. */
export function sessionHref(computerId: string, sessionId: string): string {
  return `/session/${encodeURIComponent(computerId)}/${encodeURIComponent(sessionId)}`;
}

const COMPUTER_ID = /^[a-z0-9][a-z0-9-]{0,62}:[A-Za-z0-9_-]{1,64}$/;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Validates route params; anything unexpected is rejected rather than passed to a socket. */
export function parseSessionRouteParams(params: { computer?: string | string[]; ref?: string | string[] }): { computerId: string; sessionId: string } | null {
  const computerId = first(params.computer);
  const sessionId = first(params.ref);
  if (!computerId || !sessionId) return null;
  if (!COMPUTER_ID.test(computerId) || !isSafeSessionId(sessionId)) return null;
  return { computerId, sessionId };
}

/** Tabs in the same workspace as `sessionId`, in list order (M3.5). */
export function workspaceSiblings(sessions: readonly StudioSession[], sessionId: string): StudioSession[] {
  const workspace = sessionId.split(":")[0];
  return sessions.filter((session) => session.kind === "terminal" && session.id.split(":")[0] === workspace && session.status !== "done");
}
