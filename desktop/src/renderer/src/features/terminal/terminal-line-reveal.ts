import type { TerminalRef } from "@matrix-os/contracts";
import { requestTerminalLineReveal } from "@matrix-os/ui/terminal-search";
import { parseTerminalRefKey, terminalRefKey } from "../../lib/terminal-workspaces";
import { useConnection } from "../../stores/connection";
import { captureRuntimeGeneration } from "../../stores/runtime-generation";

/** Identifies the terminal in this renderer's current owner session and computer. */
export function desktopTerminalLineRevealKey(sessionName: string): string | null {
  const { runtimeSlot, status } = useConnection.getState();
  if (status !== "signed-in" || !parseTerminalRefKey(sessionName)) return null;
  return JSON.stringify([captureRuntimeGeneration(), runtimeSlot, sessionName]);
}

/** Call after the canonical terminal is selected on the verified computer. */
export function requestDesktopTerminalLineReveal({ runtimeSlot, ref, text }: {
  runtimeSlot: string;
  ref: TerminalRef;
  text: string;
}): boolean {
  if (useConnection.getState().runtimeSlot !== runtimeSlot || !text.trim()) return false;
  const key = desktopTerminalLineRevealKey(terminalRefKey(ref));
  if (!key) return false;
  requestTerminalLineReveal(key, text);
  return true;
}
