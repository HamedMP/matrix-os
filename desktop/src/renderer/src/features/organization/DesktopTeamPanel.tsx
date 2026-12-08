import { useFeatureFlag } from "@matrix-os/ui/feature-flags";
import { createFetchTeamTransport, createTeamClient, TeamView, type OrgMembershipEventSource } from "@matrix-os/ui/team";
import { useMemo, useState } from "react";
import { useConnection } from "../../stores/connection";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";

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
export function DesktopTeamPanel({ organizationId, onInvite }: { organizationId: string; onInvite?: () => void }) {
  const platformHost = useConnection((state) => state.platformHost);
  const [flags] = useState(createDesktopFeatureFlagSource);
  const umbrella = useFeatureFlag(flags, "studio-v2");
  const teamOrg = useFeatureFlag(flags, "studio-v2-team-org");
  const events = useMemo(() => focusMembershipEvents(organizationId), [organizationId]);
  const client = useMemo(() => (platformHost ? createTeamClient(createFetchTeamTransport({ baseUrl: platformHost })) : null), [platformHost]);
  if (!client || umbrella !== true || teamOrg !== true) return null;
  return (
    <div className="mb-6 h-[420px] overflow-hidden rounded-xl border" style={{ borderColor: "var(--border)" }}>
      <TeamView client={client} organizationId={organizationId} events={events} {...(onInvite ? { onInvite } : {})} />
    </div>
  );
}
