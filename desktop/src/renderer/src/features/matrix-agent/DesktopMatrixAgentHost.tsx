import { useCallback } from "react";
import { MinimizedRabbit, useMatrixAgentInboxFeed, type AgentInboxTarget } from "@matrix-os/ui/matrix-agent";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { invoke } from "../../lib/operator";
import { openCodingAgentThread } from "../../lib/project-chat";
import { openTerminalSession } from "../mission-control/navigation-roots";
import { useConnection } from "../../stores/connection";
import { useNativeDesktopMode } from "../../stores/native-desktop-mode";
import { useTerminalAgentEvents } from "../../stores/terminal-agent-events";
import { useDesktopMatrixAgentEnabled } from "./use-desktop-matrix-agent-enabled";

function openTarget(target: AgentInboxTarget | undefined): void {
  if (!target) return;
  if (target.kind === "thread") { void openCodingAgentThread(target.threadId); return; }
  openTerminalSession(target.key);
}

/**
 * Mounted once inside the signed-in Electron shell: feeds the one agent store the
 * top-bar rabbit, the minimized rabbit and the overlay all read, and renders the
 * minimized rabbit.
 */
export default function DesktopMatrixAgentHost() {
  const enabled = useDesktopMatrixAgentEnabled();
  const generation = useConnection((state) => state.authGeneration);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  return enabled ? <EnabledHost key={`${generation}:${runtimeSlot}`} generation={generation} runtimeSlot={runtimeSlot} /> : null;
}

function EnabledHost({ generation, runtimeSlot }: { generation: number; runtimeSlot: string }) {
  const terminalTabs = useTerminalAgentEvents((state) => state.tabs);
  const mode = useNativeDesktopMode((state) => state.mode);
  const load = useCallback(() => {
    // Only the computer this host was keyed to may feed the store.
    if (useConnection.getState().authGeneration !== generation || useConnection.getState().runtimeSlot !== runtimeSlot) return Promise.reject(new Error("Runtime changed"));
    return invoke("runtime:get-summary", {});
  }, [generation, runtimeSlot]);
  useMatrixAgentInboxFeed({ load, terminalTabs });
  return <MinimizedRabbit view={mode === "canvas" ? "canvas" : "desktop"} zIndex={DESKTOP_Z_INDEX.matrixAgent} onOpenTarget={openTarget} />;
}
