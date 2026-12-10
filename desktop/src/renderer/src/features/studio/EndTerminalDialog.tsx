import { useState, type KeyboardEvent } from "react";
import { create } from "zustand";
import { Button } from "@matrix-os/ui";
import { useConnection } from "../../stores/connection";
import { useShellSessions, type ShellSessionSummary } from "../../stores/shell-sessions";

interface PendingEnd { tabId: string; sessionName: string; title: string; program: string | null }

/**
 * Herdr Cmd+W ends the focused terminal, asking first only while a program runs (spec 2706 "Shortcuts (macOS)");
 * Cmd+Shift+W only hides it. The request lives in a store so the main-process shortcut path can raise it; the
 * pane shows it in place (non-blocking), never as a modal.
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
  const api = useConnection.getState().api;
  if (!api) return false;
  return useShellSessions.getState().deleteSession(api, sessionName);
}

/** The in-pane confirm (Figma toast/card language): Enter ends, Escape keeps it running, other tabs stay usable. */
export function EndTerminalConfirm({ tabId, onEnded }: { tabId: string; onEnded: () => void }) {
  const pending = useEndTerminalRequest((s) => (s.pending?.tabId === tabId ? s.pending : null));
  const clear = useEndTerminalRequest((s) => s.clear);
  const [ending, setEnding] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!pending) return null;
  const cancel = () => { setFailed(false); clear(); };
  const end = async () => {
    setEnding(true);
    const ok = await endTerminal(pending.sessionName);
    setEnding(false);
    if (!ok) { setFailed(true); return; }
    clear();
    onEnded();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancel(); }
  };
  return (
    <div className="st-pane-confirm" role="alertdialog" aria-label={`End ${pending.title}?`} onKeyDown={onKeyDown}>
      <div className="st-pane-confirm-text">
        <span className="st-pane-confirm-title">{`End ${pending.title}?`}</span>
        <span className="st-pane-confirm-desc">{failed ? "It could not be ended. Try again." : `${pending.program ?? "A program"} is still running.`}</span>
      </div>
      <Button tone="studio" variant="ghost" size="sm" onClick={cancel}>Keep</Button>
      {/* Focus lands on End, so Enter ends and Escape keeps it. */}
      <Button tone="studio" variant="destructive" size="sm" disabled={ending} autoFocus onClick={() => void end()}>End</Button>
    </div>
  );
}
