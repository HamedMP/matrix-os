/**
 * Terminals of the previous task list. A legacy task names its running agent or
 * shell by session id (`sess_…`); the board links terminal tabs (`term.…`). The
 * session record holds the tab, so an upgraded task keeps its terminal.
 */
import { TerminalRefSchema } from "@matrix-os/contracts";
import type { WorkspaceSession } from "../agent-session-manager.js";
import { ProjectTaskError } from "./errors.js";

export interface LegacySessionLink {
  ref: string;
  title: string;
  harness: string | null;
}

/** The session's terminal, or null when it ended, is unknown, or is not this owner's session in this project. */
export type LegacySessionResolver = (input: { ownerId: string; projectSlug: string; sessionId: string }) => Promise<LegacySessionLink | null>;

interface SessionSource {
  getSession(sessionId: string): Promise<{ ok: true; session: WorkspaceSession } | { ok: false; status: number; error: { code: string } }>;
}

const LIVE = new Set(["starting", "running", "idle", "waiting"]);

export function createLegacySessionResolver(source: SessionSource): LegacySessionResolver {
  return async ({ ownerId, projectSlug, sessionId }) => {
    let result: Awaited<ReturnType<SessionSource["getSession"]>>;
    try {
      result = await source.getSession(sessionId);
    } catch (error: unknown) {
      // The import runs once: fail it so the next open retries, rather than losing the link for good.
      console.warn("[project-tasks] legacy session record unreadable", error instanceof Error ? error.name : typeof error);
      throw new ProjectTaskError("board_unavailable");
    }
    if (!result.ok) {
      if (result.status === 404 || result.status === 400) return null;
      throw new ProjectTaskError("board_unavailable");
    }
    const { session } = result;
    const terminal = TerminalRefSchema.safeParse(session.terminalRef);
    if (!terminal.success || session.ownerId !== ownerId || session.projectSlug !== projectSlug || !LIVE.has(session.runtime.status)) return null;
    return {
      ref: `term.${terminal.data.workspaceId}.${terminal.data.tabId}`,
      title: session.agent ?? "Terminal",
      harness: session.agent ?? null,
    };
  };
}
