import { useMemo, useSyncExternalStore } from "react";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { createGatewayFilesProvider, type FilesComputer } from "@matrix-os/ui/files-explorer";

/**
 * This computer in Files (Phase 1, Hamed 14:5x; contract in studio-v2-swarm/requests/ws9-to-matrix-node-this-mac-files.md).
 * Electron reads This computer through its local gateway, which Electron main supervises. WS-3 binds:
 * - `fetch`: ONE transport for `/api/files/*` only (its main-window 'local-files:request' invoke; the bearer stays
 *   in main, the renderer never fetches loopback), present while the gateway answers `ready`;
 * - `start`: the host's startComputer('local'), when it can start the gateway.
 * Unbound (no launcher yet, or stopped) This computer is listed as not running with no provider.
 */
export interface ThisMacFilesPort {
  fetch: typeof fetch | null;
  start?: () => void;
}

/** The local gateway's origin as the transport sees it; the transport maps it to the real address. */
const THIS_MAC_ORIGIN = "http://this-mac.invalid";
const MAX_LISTENERS = 32;
let port: ThisMacFilesPort | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };

/** WS-3's host binds This computer's transport and start action; returns a release. */
export function bindThisMacFiles(next: ThisMacFilesPort): () => void {
  port = next;
  emit();
  return () => {
    if (port !== next) return;
    port = null;
    emit();
  };
}

function subscribe(listener: () => void): () => void {
  if (listeners.size >= MAX_LISTENERS) listeners.delete(listeners.values().next().value!);
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** This computer as a Files computer, and the host's start action (null when the host can't start it). */
export function useThisMacFilesComputer(): { computer: FilesComputer; start: (() => void) | null } {
  const bound = useSyncExternalStore(subscribe, () => port, () => null);
  return useMemo(() => {
    const transport = bound?.fetch ?? null;
    return {
      computer: {
        id: STUDIO_LOCAL_COMPUTER_ID,
        name: "This computer",
        kind: "this_mac",
        status: transport ? "online" : "offline",
        provider: transport ? createGatewayFilesProvider(THIS_MAC_ORIGIN, transport) : null,
      },
      start: bound?.start ?? null,
    };
  }, [bound]);
}
