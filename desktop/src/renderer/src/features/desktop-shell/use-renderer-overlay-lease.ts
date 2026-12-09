import { useEffect } from "react";
import { useUi } from "../../stores/ui";

/**
 * Native app views always paint above the renderer. While a Desktop menu or
 * dialog is open, hold an overlay lease so the views step aside (the same
 * lease the existing native popovers take).
 */
export function useRendererOverlayLease(open: boolean): void {
  useEffect(() => {
    if (!open) return;
    useUi.getState().acquireRendererOverlay();
    return () => useUi.getState().releaseRendererOverlay();
  }, [open]);
}
