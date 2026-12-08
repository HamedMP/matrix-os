import { useEffect, useState } from "react";
import { useConnection } from "../../stores/connection";
import { createDesktopBrainClient } from "./desktop-brain-client";

/**
 * Whether the connected computer reports Brain enabled (`studio_v2` + `studio_v2_brain`).
 * Off, unreachable or still checking all read as false, so no entry point leads to a dead surface.
 * swarm-stub: client.flags.get("studio_v2_brain") from WS-2 replaces the status probe.
 */
export function useBrainAvailable(): boolean {
  const api = useConnection((state) => state.api);
  const slot = useConnection((state) => state.runtimeSlot);
  const [available, setAvailable] = useState<{ key: string; enabled: boolean } | null>(null);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    createDesktopBrainClient(api.forRuntime(slot)).status()
      .then((status) => { if (!cancelled) setAvailable({ key: slot, enabled: status.enabled }); })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.debug("[brain] status unavailable:", error instanceof Error ? error.name : typeof error);
        setAvailable({ key: slot, enabled: false });
      });
    return () => { cancelled = true; };
  }, [api, slot]);
  return Boolean(api) && available?.key === slot && available.enabled;
}
