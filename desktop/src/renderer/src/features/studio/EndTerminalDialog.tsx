import { PaneEndConfirm } from "@matrix-os/ui/studio";
import { create } from "zustand";
import type { ShellSessionSummary } from "../../stores/shell-sessions";

interface PendingEnd { tabId: string; sessionName: string; title: string; program: string; shortcut: { currentTarget(): boolean; closeView(): void; end(): Promise<boolean> } }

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

/** The in-pane confirm (Figma toast/card language): Enter ends, Escape keeps it running, other tabs stay usable. */
export function EndTerminalConfirm({ tabId, paneSession }: { tabId: string; paneSession?: string }) {
  const pending = useEndTerminalRequest((s) => s.pending?.tabId === tabId ? s.pending : null);
  if (!pending || (paneSession && paneSession !== pending.sessionName)) return null;
  const clear = () => {
    const store = useEndTerminalRequest.getState();
    if (store.pending === pending) store.clear();
  };
  return <PaneEndConfirm key={pending.sessionName} title={pending.title} program={pending.program} onKeep={clear} onEnd={async () => {
    if (!pending.shortcut.currentTarget()) { clear(); return false; }
    if (!await pending.shortcut.end()) return false;
    clear();
    pending.shortcut.closeView();
    return true;
  }} />;
}
