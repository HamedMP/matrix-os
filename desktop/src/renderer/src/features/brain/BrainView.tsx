import { useMemo } from "react";
import { BrainSurface } from "@matrix-os/ui/brain";
import type { TabSurfaceProps } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { createDesktopBrainClient } from "./desktop-brain-client";
import { captureKeyFor } from "./capture-key";

/** The Brain tab in Electron Desktop. A new account or computer gets a fresh client and store. */
export default function BrainView(props: Partial<TabSurfaceProps>) {
  const api = useConnection((state) => state.api);
  const slot = useConnection((state) => state.runtimeSlot);
  const client = useMemo(() => (api ? createDesktopBrainClient(api.forRuntime(slot)) : null), [api, slot]);
  if (!client) return null;
  return <BrainSurface client={client} computerName={slot === "primary" ? "Main computer" : slot} openCaptureKey={captureKeyFor(props)} />;
}
