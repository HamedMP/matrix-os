import { useMemo } from "react";
import { BrainSettingsPanel } from "@matrix-os/ui/brain";
import { useConnection } from "../../stores/connection";
import { createDesktopBrainClient } from "./desktop-brain-client";

/** Settings → Brain in Electron Desktop, for the connected computer. */
export default function BrainSettingsPage() {
  const api = useConnection((state) => state.api);
  const slot = useConnection((state) => state.runtimeSlot);
  const client = useMemo(() => (api ? createDesktopBrainClient(api.forRuntime(slot)) : null), [api, slot]);
  if (!client) return null;
  return <BrainSettingsPanel client={client} />;
}
