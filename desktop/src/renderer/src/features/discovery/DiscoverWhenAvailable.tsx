import { useEffect, useState, type ReactNode } from "react";
import { buildGatewayUrl } from "../../lib/api";
import { useConnection } from "../../stores/connection";

/** Renders its children only when this computer answers Discover's status (flags on), so entry points stay absent otherwise. */
export function DiscoverWhenAvailable({ children }: { children: ReactNode }) {
  const api = useConnection((state) => state.api);
  const slot = useConnection((state) => state.runtimeSlot);
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (!api) return;
    const controller = new AbortController();
    // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- one bounded status probe per computer switch decides whether the entry point exists; there is no cache layer in the Electron renderer for it
    void fetch(buildGatewayUrl(api.baseUrl, "/api/discovery/status", slot), { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) })
      .then((response) => { if (!controller.signal.aborted) setAvailable(response.ok); })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          console.warn("[discover] status unavailable", error instanceof Error ? error.name : "UnknownError");
          setAvailable(false);
        }
      });
    return () => controller.abort();
  }, [api, slot]);
  return available ? <>{children}</> : null;
}
