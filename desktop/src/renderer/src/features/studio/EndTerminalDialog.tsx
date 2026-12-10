import { PaneEndConfirm } from "@matrix-os/ui/studio";
import { create } from "zustand";
import { LOCAL_TERMINAL_SESSION_PREFIX } from "../../../../shared/local-terminals";
import { invoke } from "../../lib/operator";
import { useConnection } from "../../stores/connection";
import { useShellSessions, type ShellSessionSummary } from "../../stores/shell-sessions";

interface PendingEnd { tabId: string; sessionName: string; title: string; program: string | null; shortcut?: { currentTarget(): boolean; closeView(): void } }

/**
 * Current-computer Delete and the focused pane shortcut share one pending confirmation.
 * The shortcut retains the exact view to remove after the computer confirms End.
 */
export const useEndTerminalRequest = create<{ pending: PendingEnd | null; request: (pending: PendingEnd) => void; clear: () => void }>()((set) => ({
  pending: null,
  request: (pending) => set({ pending }),
  clear: () => set({ pending: null }),
}));

/** The program a terminal is running that ending it would stop: its agent while one works or waits. */
export function runningProgram(session: Pick<ShellSessionSummary, "agent" | "agentVisualStatus" | "visualStatus"> & { program?: { name: string } | null }): string | null {
  // herdr-parity's foreground process, when known, is the truth: a shell at its prompt asks nothing.
  if (session.program !== undefined) return session.program && !/^(ba|z|fi|da)?sh$/.test(session.program.name) ? session.program.name : null;
  const state = session.agentVisualStatus ?? session.visualStatus;
  if (session.agent && state !== "finished" && state !== "idle") return session.agent;
  return state === "running" || state === "waiting" ? "a program" : null;
}

/** Ends a current-computer terminal; true once the computer confirms. */
export async function endTerminal(sessionName: string): Promise<boolean> {
  if (sessionName.startsWith(LOCAL_TERMINAL_SESSION_PREFIX)) {
    try { return (await invoke("local-terminal:kill", { id: sessionName.slice(LOCAL_TERMINAL_SESSION_PREFIX.length) })).ok; }
    catch (error: unknown) {
      console.warn("[studio] end local terminal failed:", error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  }
  const api = useConnection.getState().api;
  if (!api) return false;
  return useShellSessions.getState().deleteSession(api, sessionName);
}

/** The in-pane confirm (Figma toast/card language): Enter ends, Escape keeps it running, other tabs stay usable. */
export function EndTerminalConfirm({ tabId, paneSession, rowOnly, onEnded }: { tabId: string; paneSession?: string; rowOnly?: boolean; onEnded?: () => void }) {
  const pending = useEndTerminalRequest((s) => s.pending?.tabId === tabId ? s.pending : null);
  if (!pending || (rowOnly && pending.shortcut) || (paneSession && (!pending.shortcut || paneSession !== pending.sessionName))) return null;
  const clear = () => {
    const store = useEndTerminalRequest.getState();
    if (store.pending === pending) store.clear();
  };
  return <PaneEndConfirm key={pending.sessionName} title={pending.title} program={pending.program} onKeep={clear} onEnd={async () => {
    if (pending.shortcut && !pending.shortcut.currentTarget()) { clear(); return false; }
    if (!await endTerminal(pending.sessionName)) return false;
    clear();
    if (pending.shortcut) pending.shortcut.closeView();
    else onEnded?.();
    return true;
  }} />;
}
