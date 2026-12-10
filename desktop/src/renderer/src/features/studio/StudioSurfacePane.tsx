import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { Button } from "@matrix-os/ui";
import { EmptyState, PaneErrorBoundary, resolveTabSurface, tabSurfaces, useRegistry, useStudioPageBack } from "@matrix-os/ui/studio";
import { LayoutGrid } from "lucide-react";
import { useDesktopFlagLookup, useDesktopStudioGate } from "./use-desktop-studio-flags";

/** Renders a tab whose surface was registered with `registerTabSurface` (program D7/D13). */
export function StudioSurfacePane({ tabId, studioRef, active }: { tabId: string; studioRef: StudioTabRef; active: boolean }) {
  const surfaces = useRegistry(tabSurfaces);
  const isFlagOn = useDesktopFlagLookup();
  const shell = useDesktopStudioGate((s) => s.shell);
  // A full-page surface (Figma 4.3) gets the host's "Back to app".
  const back = useStudioPageBack();
  const surface = resolveTabSurface(studioRef, surfaces);
  if (shell !== true || !surface || (surface.flag && !isFlagOn(surface.flag))) {
    return (
      <div className="st-root" style={{ display: "flex", flex: 1 }}>
        <EmptyState icon={LayoutGrid} title="This page isn't available" description="It may be turned off for your account, or not installed in this version."
          actions={surface?.page && back ? <Button tone="studio" variant="secondary" size="sm" onClick={back}>Back to app</Button> : undefined} />
      </div>
    );
  }
  const Surface = surface.component;
  return (
    <PaneErrorBoundary name={`tab:${surface.id}`}>
      <Surface tabId={tabId} tabRef={studioRef} active={active} onBack={surface.page ? back ?? undefined : undefined} />
    </PaneErrorBoundary>
  );
}
