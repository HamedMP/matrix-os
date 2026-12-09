import { useMemo } from "react";
import { AccountPoolCard } from "@matrix-os/ui/ai-accounts";
import { useConnection } from "../../stores/connection";
import { createDesktopAccountPoolClient } from "./account-pool-client";

/** The account pool card under Agents & providers on Electron Desktop (spec 2792 LC-18, LC-25). */
export function DesktopAccountPool() {
  const api = useConnection((state) => state.api);
  const client = useMemo(() => (api ? createDesktopAccountPoolClient(api) : null), [api]);
  return client ? <div className="px-5 pb-6"><AccountPoolCard client={client} /></div> : null;
}
