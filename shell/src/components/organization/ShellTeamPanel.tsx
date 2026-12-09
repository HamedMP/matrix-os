"use client";

import { useFeatureFlag } from "@matrix-os/ui/feature-flags";
import { createFetchTeamTransport, createTeamClient, TeamSettingsPanel, type OrgMembershipEventSource } from "@matrix-os/ui/team";
import { useMemo, useState } from "react";
import { useBrowserOrigin } from "@/hooks/useBrowserOrigin";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";

/**
 * swarm-stub: org.membership.changed from the WS-2 platform stream. Until it lands, the
 * Team roster refreshes when the window regains focus.
 */
function focusMembershipEvents(organizationId: string): OrgMembershipEventSource {
  return {
    subscribe(listener) {
      const onFocus = () => listener({ organizationId, membershipEpoch: Number.MAX_SAFE_INTEGER });
      window.addEventListener("focus", onFocus);
      return () => window.removeEventListener("focus", onFocus);
    },
  };
}

function copyText(text: string) {
  void navigator.clipboard?.writeText(text).catch((error: unknown) => {
    console.warn("[team] copy failed", error instanceof Error ? error.name : "UnknownError");
  });
}

/** Web Desktop / Web Canvas mount of the shared Team page (spec 2789 A1), behind studio-v2 + studio-v2-team-org. */
export function ShellTeamPanel({ organizationId, organizationName }: { organizationId: string; organizationName: string }) {
  const origin = useBrowserOrigin();
  const [flags] = useState(() => getShellFeatureFlagSource());
  const umbrella = useFeatureFlag(flags, "studio-v2");
  const teamOrg = useFeatureFlag(flags, "studio-v2-team-org");
  const inviteLinks = useFeatureFlag(flags, "team-invite-links");
  const fdeFleets = useFeatureFlag(flags, "fde-fleets");
  const events = useMemo(() => focusMembershipEvents(organizationId), [organizationId]);
  const client = useMemo(() => (origin ? createTeamClient(createFetchTeamTransport({ baseUrl: origin })) : null), [origin]);
  if (!client || umbrella !== true || teamOrg !== true) return null;
  return (
    <div className="mx-auto mt-6 max-w-2xl">
      <TeamSettingsPanel client={client} organizationId={organizationId} organizationName={organizationName} events={events} linksEnabled={inviteLinks === true} fdeEnabled={fdeFleets === true} onCopy={copyText} />
    </div>
  );
}
