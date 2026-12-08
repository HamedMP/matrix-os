import { useFeatureFlag } from "@matrix-os/ui/feature-flags";
import { createFetchTeamTransport, createTeamClient, TeamSettingsPanel, type OrgMembershipEventSource } from "@matrix-os/ui/team";
import { useMemo, useState } from "react";
import { useConnection } from "../../stores/connection";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";

function copyText(text: string) {
  void navigator.clipboard?.writeText(text).catch((error: unknown) => {
    console.warn("[team] copy failed", error instanceof Error ? error.name : "UnknownError");
  });
}

/** swarm-stub: org.membership.changed from the WS-2 platform stream; refresh on window focus until then. */
function focusMembershipEvents(organizationId: string): OrgMembershipEventSource {
  return {
    subscribe(listener) {
      const onFocus = () => listener({ organizationId, membershipEpoch: Number.MAX_SAFE_INTEGER });
      window.addEventListener("focus", onFocus);
      return () => window.removeEventListener("focus", onFocus);
    },
  };
}

/** Electron Desktop mount of the shared Team page (spec 2789 A1), behind studio-v2 + studio-v2-team-org. */
export function DesktopTeamPanel({ organizationId, organizationName }: { organizationId: string; organizationName: string }) {
  const platformHost = useConnection((state) => state.platformHost);
  const [flags] = useState(createDesktopFeatureFlagSource);
  const umbrella = useFeatureFlag(flags, "studio-v2");
  const teamOrg = useFeatureFlag(flags, "studio-v2-team-org");
  const inviteLinks = useFeatureFlag(flags, "team-invite-links");
  const fdeFleets = useFeatureFlag(flags, "fde-fleets");
  const events = useMemo(() => focusMembershipEvents(organizationId), [organizationId]);
  const client = useMemo(() => (platformHost ? createTeamClient(createFetchTeamTransport({ baseUrl: platformHost })) : null), [platformHost]);
  if (!client || umbrella !== true || teamOrg !== true) return null;
  return (
    <div className="mb-6">
      <TeamSettingsPanel client={client} organizationId={organizationId} organizationName={organizationName} events={events} linksEnabled={inviteLinks === true} fdeEnabled={fdeFleets === true} onCopy={copyText} />
    </div>
  );
}
