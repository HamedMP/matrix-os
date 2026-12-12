import { BoundBrainSurface, useBrainCaptureRequest } from "@matrix-os/ui/brain";
import type { TabSurfaceProps } from "@matrix-os/ui/studio";
import { captureKeyFor } from "./capture-key";
import { useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";

/** The Brain tab in Electron Desktop. A new account or computer gets a fresh client and store. */
export default function BrainView(props: Partial<TabSurfaceProps>) {
  const shortcutCapture = useBrainCaptureRequest();
  const isFlagOn = useDesktopFlagLookup();
  return (
    <BoundBrainSurface
      openCaptureKey={shortcutCapture ?? captureKeyFor(props)}
      studioActive={props.active} memoryAvailable={isFlagOn("studio_v2_chat")} />
  );
}
