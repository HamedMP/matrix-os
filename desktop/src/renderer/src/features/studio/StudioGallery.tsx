import "@matrix-os/ui/terminal-search.css";
import "@matrix-os/ui/terminal-appearance.css";
import { useSyncExternalStore } from "react";
import { OrgAppCatalogGallery, TeamRosterGallery, TEAM_STUDIO_FLAG } from "@matrix-os/ui/team";
import { AgentsGallery, ReviewBatchGallery, TestsCiGallery, UsageSegmentGallery, WatchdogGallery } from "@matrix-os/ui/agents";
import { ImportInsightsGallery, ReferralGallery } from "@matrix-os/ui/growth";
import { StudioGallery, useStudioRootAttributes } from "@matrix-os/ui/studio";
import { MessagingConversationGallery } from "@matrix-os/ui/messaging-conversation-gallery";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { bundledDesktopIconForPath } from "../desktop-shell/bundled-desktop-icon";
import { useDesktopFlagLookup, useDesktopStudioGate } from "./use-desktop-studio-flags";
import { useDesktopStudioMaterial } from "../window/use-native-window-appearance";

const GALLERY_HASH = "#studio-gallery";

function subscribeHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

function DesktopStudioGalleryOverlay() {
  const flags = { shell: useDesktopStudioGate((s) => s.shell) };
  const isFlagOn = useDesktopFlagLookup();
  const enabled = flags.shell === true;
  useStudioRootAttributes(enabled, undefined, useDesktopStudioMaterial());
  if (!enabled) return null;
  return (
    <div style={{ position: "fixed", inset: 0, overflow: "auto", zIndex: DESKTOP_Z_INDEX.dialog }}>
      <StudioGallery showTerminalFixtures={isFlagOn("studio_v2_terminals")} showAgentFixtures={isFlagOn("studio_v2_agents")}>
        {isFlagOn(TEAM_STUDIO_FLAG) && <><TeamRosterGallery bundledIconForPath={bundledDesktopIconForPath} /><OrgAppCatalogGallery /></>}
        {import.meta.env.DEV && isFlagOn("studio_v2_messaging") && <MessagingConversationGallery />}
        <AgentsGallery /><TestsCiGallery /><UsageSegmentGallery /><ReviewBatchGallery /><WatchdogGallery />
        {isFlagOn("studio_v2_growth") && <><ImportInsightsGallery /><ReferralGallery /></>}
      </StudioGallery>
    </div>
  );
}

/** Electron host for the Figma comparison gallery: open with `#studio-gallery` while both flags are on. */
export function DesktopStudioGalleryGate() {
  const open = useSyncExternalStore(subscribeHash, () => window.location.hash === GALLERY_HASH, () => false);
  return open ? <DesktopStudioGalleryOverlay /> : null;
}
