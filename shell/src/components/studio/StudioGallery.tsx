"use client";

import { OrgAppCatalogGallery, TeamRosterGallery, TEAM_STUDIO_FLAG } from "@matrix-os/ui/team";
import { AgentsGallery, ReviewBatchGallery, TestsCiGallery, UsageSegmentGallery, WatchdogGallery } from "@matrix-os/ui/agents";
import { GmailChatGallery, ImportInsightsGallery, ReferralGallery } from "@matrix-os/ui/growth";
import { StudioGallery, useStudioRootAttributes } from "@matrix-os/ui/studio";
import { useShellStudioFlags, useShellFlagLookup } from "./use-shell-studio-flags";

/** Web host for the Figma comparison gallery; renders nothing unless both Studio flags are on. */
export function WebStudioGallery() {
  const flags = useShellStudioFlags();
  const isFlagOn = useShellFlagLookup();
  const enabled = flags.shell === true;
  useStudioRootAttributes(enabled);
  if (flags.shell === null) return null;
  if (!enabled) return <p style={{ padding: 24 }}>Studio is not enabled for this account.</p>;
  return (
    <div style={{ position: "fixed", inset: 0, overflow: "auto" }}>
      <StudioGallery showTerminalFixtures={isFlagOn("studio_v2_terminals")} showAgentFixtures={isFlagOn("studio_v2_agents")}>
        {isFlagOn(TEAM_STUDIO_FLAG) && <><TeamRosterGallery /><OrgAppCatalogGallery /></>}
        <AgentsGallery /><TestsCiGallery /><UsageSegmentGallery /><ReviewBatchGallery /><WatchdogGallery />
        {isFlagOn("studio_v2_growth") && <><ImportInsightsGallery /><ReferralGallery /><GmailChatGallery /></>}
      </StudioGallery>
    </div>
  );
}
