import { TerminalRefSchema } from "@matrix-os/contracts";
import { TerminalFolderSampleSchema } from "@matrix-os/contracts/terminal-agent-status";
import type { ComputerBinding } from "@matrix-os/ui/computers";
import { claimTerminalEnd } from "@matrix-os/ui/terminal-agents";
import { LOCAL_TERMINAL_SESSION_PREFIX, LocalTerminalAddressSchema, LocalTerminalIdSchema, type LocalTerminalEndProof } from "../../../../shared/local-terminals";
import { useConnection } from "../../stores/connection";
import { shellSessionForeground, useShellSessions } from "../../stores/shell-sessions";
import { invoke } from "../../lib/operator";

/** Capture one verified owner, machine, runtime, and incarnation for the End intent. */
export function bindGuardedTerminalEnd(sessionName: string, binding?: ComputerBinding): (() => Promise<boolean>) | null {
  if (sessionName.startsWith(LOCAL_TERMINAL_SESSION_PREFIX)) {
    const address = sessionName.slice(LOCAL_TERMINAL_SESSION_PREFIX.length);
    if (!LocalTerminalAddressSchema.safeParse(address).success) return null;
    return async () => {
      try { return (await invoke("local-terminal:kill", { id: address })).ok; }
      catch (error: unknown) {
        console.warn("[studio] end local terminal failed:", error instanceof Error ? error.name : "UnknownError");
        return false;
      }
    };
  }
  const hosted = bindHostedTerminalEnd(sessionName, binding);
  return hosted ? async () => (await hosted.end()) === true : null;
}

export function bindFocusedNativeTerminalEnd(sessionName: string, expected?: LocalTerminalEndProof) {
  if (!expected || !sessionName.startsWith(LOCAL_TERMINAL_SESSION_PREFIX)) return null;
  const id = sessionName.slice(LOCAL_TERMINAL_SESSION_PREFIX.length);
  if (!LocalTerminalIdSchema.safeParse(id).success) return null;
  return {
    foreground: expected.foreground,
    end: async () => {
      try { return (await invoke("local-terminal:kill", { id, expected })).ok; }
      catch (error: unknown) {
        console.warn("[studio] guarded native terminal End failed:", error instanceof Error ? error.name : "UnknownError");
        return false;
      }
    },
  };
}

export function bindHostedTerminalEnd(sessionName: string, binding?: ComputerBinding, requireForeground = false) {
  if (binding?.kind !== "hosted") return null;
  const { authGeneration } = useConnection.getState();
  const bindingIsCurrent = () => {
    const connection = useConnection.getState();
    return !binding.signal.aborted && connection.status === "signed-in" && connection.authGeneration === authGeneration
      && connection.userId === binding.target.ownerId && connection.runtimeSlot === binding.target.runtimeSlot;
  };
  if (!bindingIsCurrent()) return null;
  const listed = () => useShellSessions.getState().sessions.find((session) => session.name === sessionName);
  const session = listed();
  const ref = TerminalRefSchema.safeParse({ workspaceId: session?.workspaceId, tabId: session?.tabId });
  const incarnation = TerminalFolderSampleSchema.shape.incarnation.safeParse(session?.incarnation);
  if (!ref.success || !incarnation.success || sessionName !== `${ref.data.workspaceId}:${ref.data.tabId}`) return null;
  const path = `/api/terminal/workspaces/${ref.data.workspaceId}/tabs/${ref.data.tabId}/end?expectedIncarnation=${incarnation.data}`;
  const foregroundNow = () => shellSessionForeground(binding.target.runtimeSlot, { ...ref.data, incarnation: incarnation.data });
  const foreground = requireForeground ? foregroundNow() : undefined;
  if (requireForeground && !foreground?.name) return null;

  const end = async () => {
    if (!bindingIsCurrent() || listed()?.incarnation !== incarnation.data) return false;
    if (requireForeground) {
      const current = foregroundNow();
      if (!current || !foreground || current.name !== foreground.name || current.agent !== foreground.agent) return false;
    }
    const release = claimTerminalEnd(binding.target, { ...ref.data, incarnation: incarnation.data });
    if (!release) return undefined;
    try {
      const response = await binding.request(path, { method: "DELETE", timeoutMs: 10_000 });
      if (response.status !== 204 || !bindingIsCurrent()) return false;
      const current = listed();
      if (current && current.incarnation !== incarnation.data) return false;
      useShellSessions.setState((state) => ({
        sessions: state.sessions.filter((item) => item.name !== sessionName || item.incarnation !== incarnation.data),
        loadSequence: state.loadSequence + 1,
        authoritativeRevision: state.authoritativeRevision + 1,
        loading: false,
      }));
      return true;
    } catch (error: unknown) {
      if (!binding.signal.aborted) console.warn("[studio] guarded terminal End failed:", error instanceof Error ? error.name : "UnknownError");
      return false;
    } finally {
      release();
    }
  };
  return { end, foreground };
}
