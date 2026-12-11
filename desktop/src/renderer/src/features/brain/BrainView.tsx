import { useMemo } from "react";
import { BrainSurface, useBrainCaptureRequest } from "@matrix-os/ui/brain";
import type { TabSurfaceProps } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { createDesktopBrainClient } from "./desktop-brain-client";
import { captureKeyFor } from "./capture-key";
import { applyDesktopBrainAskRequest, desktopBrainAskRequest } from "./open-desktop-brain-ask";
import { useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";

import { useTabs } from "../../stores/tabs";
import { useDesktopSurfaces } from "../../stores/desktop-surfaces";

/** App search results open their app tab, like the launcher does. */
function openApp(slug: string, title: string): void {
  const tabId = useTabs.getState().openTab({ kind: "app", slug, title, appIdentity: slug });
  useDesktopSurfaces.getState().activateSurface(tabId);
}

/** The Brain tab in Electron Desktop. A new account or computer gets a fresh client and store. */
export default function BrainView(props: Partial<TabSurfaceProps>) {
  const api = useConnection((state) => state.api);
  const slot = useConnection((state) => state.runtimeSlot);
  const client = useMemo(() => (api ? createDesktopBrainClient(api.forRuntime(slot)) : null), [api, slot]);
  const shortcutCapture = useBrainCaptureRequest();
  const isFlagOn = useDesktopFlagLookup();
  if (!client) return null;
  return (
    <BrainSurface client={client} computerName={slot === "primary" ? "Main computer" : slot}
      openCaptureKey={shortcutCapture ?? captureKeyFor(props)} onOpenApp={openApp} openAskRequest={desktopBrainAskRequest(props.tabRef)}
      applyAskRequest={applyDesktopBrainAskRequest}
      studioActive={props.active} memoryAvailable={isFlagOn("studio_v2_chat")} />
  );
}
