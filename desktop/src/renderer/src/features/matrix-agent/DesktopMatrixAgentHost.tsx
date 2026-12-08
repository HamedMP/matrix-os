import { useCallback } from "react";
import { useMatrixAgentInboxFeed } from "@matrix-os/ui/matrix-agent";
import { invoke } from "../../lib/operator";
import { useConnection } from "../../stores/connection";
import { useTerminalAgentEvents } from "../../stores/terminal-agent-events";
import { useDesktopMatrixAgentEnabled } from "./use-desktop-matrix-agent-enabled";

/**
 * Mounted once inside the signed-in Electron shell: feeds the one agent store the
 * top-bar rabbit, the minimized rabbit and the overlay all read.
 */
export default function DesktopMatrixAgentHost() {
  const enabled = useDesktopMatrixAgentEnabled();
  const generation = useConnection((state) => state.authGeneration);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  return enabled ? <EnabledHost key={`${generation}:${runtimeSlot}`} generation={generation} runtimeSlot={runtimeSlot} /> : null;
}

function EnabledHost({ generation, runtimeSlot }: { generation: number; runtimeSlot: string }) {
  const terminalTabs = useTerminalAgentEvents((state) => state.tabs);
  const load = useCallback(() => {
    // Only the computer this host was keyed to may feed the store.
    if (useConnection.getState().authGeneration !== generation || useConnection.getState().runtimeSlot !== runtimeSlot) return Promise.reject(new Error("Runtime changed"));
    return invoke("runtime:get-summary", {});
  }, [generation, runtimeSlot]);
  useMatrixAgentInboxFeed({ load, terminalTabs });
  return null;
}
