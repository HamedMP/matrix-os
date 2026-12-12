import { BoundBrainSurface, useBrainCaptureRequest } from "@matrix-os/ui/brain";
import type { TabSurfaceProps } from "@matrix-os/ui/studio";
import { captureKeyFor } from "./capture-key";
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
  const shortcutCapture = useBrainCaptureRequest();
  const isFlagOn = useDesktopFlagLookup();
  return (
    <BoundBrainSurface
      openCaptureKey={shortcutCapture ?? captureKeyFor(props)} onOpenApp={openApp}
      studioActive={props.active} memoryAvailable={isFlagOn("studio_v2_chat")} />
  );
}
