import { useMemo } from "react";
import { useStoreEnabled } from "@matrix-os/ui/store";
import { useConnection } from "../../stores/connection";
import { createElectronStorePort } from "./electron-store-port";

/** Gate for the Store launcher entry: `studio_v2 && studio_v2_store` on the active computer. */
export function useElectronStoreEnabled(): boolean {
  const api = useConnection(state => state.api);
  const runtimeSlot = useConnection(state => state.runtimeSlot);
  const port = useMemo(() => api ? createElectronStorePort(api, runtimeSlot, "", () => undefined) : null, [api, runtimeSlot]);
  return useStoreEnabled(port);
}
