import { useEffect, useState } from "react";
import { createStoreClient, type StorePort } from "./store-port.js";

/** Off until this gateway connection has supplied its Store flag. */
export function useStoreEnabled(port: StorePort | null): boolean {
  const [result, setResult] = useState<{ port: StorePort; enabled: boolean } | null>(null);
  useEffect(() => {
    if (!port) return;
    const controller = new AbortController();
    createStoreClient(port).enabled(controller.signal).then(
      enabled => { if (!controller.signal.aborted) setResult({ port, enabled }); },
      () => { if (!controller.signal.aborted) setResult({ port, enabled: false }); },
    );
    return () => controller.abort();
  }, [port]);
  return result?.port === port && result.enabled;
}
