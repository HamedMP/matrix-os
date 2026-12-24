import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { EmptyState, PaneErrorBoundary, resolveTabSurface, tabSurfaces, useRegistry } from "@matrix-os/ui/studio";
import { LayoutGrid } from "lucide-react";
import { useDesktopFlagLookup, useDesktopStudioGate } from "./use-desktop-studio-flags";

/** Renders a tab whose surface was registered with `registerTabSurface` (program D7/D13). */
export function StudioSurfacePane({ tabId, studioRef, active, onBack }: { tabId: string; studioRef: StudioTabRef; active: boolean; onBack?: () => void }) {
  const surfaces = useRegistry(tabSurfaces);
  const isFlagOn = useDesktopFlagLookup();
  const shell = useDesktopStudioGate((s) => s.shell);
  const surface = resolveTabSurface(studioRef, surfaces);
  if (shell !== true || !surface || (surface.flag && !isFlagOn(surface.flag))) {
    return (
      <div className="st-root" style={{ display: "flex", flex: 1 }}>
        <EmptyState icon={LayoutGrid} title="This page isn't available" description="It may be turned off for your account, or not installed in this version." />
      </div>
    );
  }
  const Surface = surface.component;
  return (
    <PaneErrorBoundary name={`tab:${surface.id}`}>
      <Surface tabId={tabId} tabRef={studioRef} active={active} onBack={onBack} />
    </PaneErrorBoundary>
  );
}
