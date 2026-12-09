import { useEffect, useState } from "react";
import { createStoreClient, type StorePort } from "./store-port.js";

/** swarm-stub: client.flags.get("studio_v2_store") from WS-2. Off until the gateway says on. */
export function useStoreEnabled(port: StorePort | null): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (!port) { setEnabled(false); return; }
    const controller = new AbortController();
    createStoreClient(port).enabled(controller.signal).then(
      value => { if (!controller.signal.aborted) setEnabled(value); },
      () => { if (!controller.signal.aborted) setEnabled(false); },
    );
    return () => controller.abort();
  }, [port]);
  return enabled;
}
