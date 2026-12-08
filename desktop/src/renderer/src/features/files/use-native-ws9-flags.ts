import { useCallback } from "react";
import { useWs9Flags, type Ws9Flags } from "@matrix-os/ui/desktop";
import { useConnection } from "../../stores/connection";

/** WS-9 flags for the connected computer, or null until the first answer. Fails closed when signed out. */
export function useNativeWs9Flags(): Ws9Flags | null {
  const api = useConnection((state) => state.api);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const loadFlags = useCallback(async () => {
    if (!api) throw new Error("not connected");
    return api.get<unknown>("/api/ws9/flags");
  }, [api]);
  return useWs9Flags(api ? `native:${runtimeSlot}` : null, api ? loadFlags : null);
}
