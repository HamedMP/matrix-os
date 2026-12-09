import { useSyncExternalStore } from "react";
import { AdoptedTerminalPreview } from "@matrix-os/ui/setup-import";
import { StudioGallery, useStudioRootAttributes } from "@matrix-os/ui/studio";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { desktopStudioMaterial, useDesktopStudioGate, useDesktopFlagLookup } from "./use-desktop-studio-flags";

const GALLERY_HASH = "#studio-gallery";

function subscribeHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

function DesktopStudioGalleryOverlay() {
  const flags = { shell: useDesktopStudioGate((s) => s.shell) };
  const flagOn = useDesktopFlagLookup();
  const enabled = flags.shell === true;
  useStudioRootAttributes(enabled, undefined, desktopStudioMaterial());
  if (!enabled) return null;
  return <div style={{ position: "fixed", inset: 0, zIndex: DESKTOP_Z_INDEX.dialog }}><StudioGallery>{flagOn("studio_v2_setup_import") && <AdoptedTerminalPreview />}</StudioGallery></div>;
}

/** Electron host for the Figma comparison gallery: open with `#studio-gallery` while both flags are on. */
export function DesktopStudioGalleryGate() {
  const open = useSyncExternalStore(subscribeHash, () => window.location.hash === GALLERY_HASH, () => false);
  return open ? <DesktopStudioGalleryOverlay /> : null;
}
