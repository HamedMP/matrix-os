import { useMemo } from "react";
import { AccountPoolCard } from "@matrix-os/ui/ai-accounts";
import { useConnection } from "../../stores/connection";
import { createDesktopAccountPoolClient } from "./account-pool-client";

/** The account pool card under Agents & providers on Electron Desktop (spec 2792 LC-18, LC-25). */
export function DesktopAccountPool() {
  const api = useConnection((state) => state.api);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const client = useMemo(() => api && createDesktopAccountPoolClient(api.forSession({ runtimeSlot, authGeneration })),
    [api, runtimeSlot, authGeneration]);
  // 5.5 switching choices are live (WS-5 4a589325ac + WS-15 9eafd9b992), still opt-in and per harness.
  return client ? <div className="pb-6"><AccountPoolCard key={JSON.stringify([runtimeSlot, authGeneration])} client={client} midTaskSwitchAvailable /></div> : null;
}
