import { useEffect, useId, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { StudioGallery, useStudioRootAttributes } from "@matrix-os/ui/studio";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { desktopStudioMaterial, useDesktopStudioGate } from "./use-desktop-studio-flags";

const GALLERY_HASH = "#studio-gallery";

function subscribeHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

function DesktopStudioGalleryOverlay() {
  const flags = { shell: useDesktopStudioGate((s) => s.shell) };
  const enabled = flags.shell === true;
  useStudioRootAttributes(enabled, undefined, desktopStudioMaterial());
  if (!enabled) return null;
  return <div style={{ position: "fixed", inset: 0, zIndex: DESKTOP_Z_INDEX.dialog }}><StudioGallery NotificationHost={GalleryNotification} /></div>;
}

function GalleryNotification({ children }: { children: ReactNode }) {
  const id = useId();
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    toast.custom(() => <div ref={setContainer} />, { id, duration: Infinity, dismissible: false });
    return () => { toast.dismiss(id); };
  }, [id]);
  return container ? createPortal(children, container) : null;
}

/** Electron host for the Figma comparison gallery: open with `#studio-gallery` while both flags are on. */
export function DesktopStudioGalleryGate() {
  const open = useSyncExternalStore(subscribeHash, () => window.location.hash === GALLERY_HASH, () => false);
  return open ? <DesktopStudioGalleryOverlay /> : null;
}
