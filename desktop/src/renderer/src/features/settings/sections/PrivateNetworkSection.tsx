import { useMemo } from "react";
import { createPrivateNetworkClient, PrivateNetworkPanel, type PrivateNetworkClient } from "@matrix-os/ui/private-network";
import type { ApiClient } from "../../../lib/api";
import { useConnection } from "../../../stores/connection";

/** The private network client on one runtime; also used by Agents & providers' This computer card (Figma 93.6). */
export function desktopPrivateNetworkClient(runtime: ApiClient): PrivateNetworkClient {
  return createPrivateNetworkClient({
    get: (path, signal) => runtime.get(path, { signal, cache: "no-store" }),
    post: (path, body, signal, options) =>
      runtime.post(path, body, options?.timeoutMs ? { signal, timeoutMs: options.timeoutMs } : { signal }),
    delete: (path, body, signal) => runtime.delete(path, body, { signal }),
  });
}

/** Electron Desktop Settings -> System private network panel, bound to the active runtime. */
export default function PrivateNetworkSection() {
  const api = useConnection((s) => s.api);
  const runtimeSlot = useConnection((s) => s.runtimeSlot),
    authGeneration = useConnection((s) => s.authGeneration);
  const client = useMemo(() => (api ? desktopPrivateNetworkClient(api.forRuntime(runtimeSlot)) : null), [api, runtimeSlot]);
  if (!client) return null;
  return <PrivateNetworkPanel key={`${runtimeSlot}:${authGeneration}`} client={client} />;
}
