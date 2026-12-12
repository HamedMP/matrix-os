"use client";

import { useFeatureFlag } from "@matrix-os/ui/feature-flags";
import { createFetchTeamTransport, createTeamClient, TeamView, type OrgMembershipEventSource } from "@matrix-os/ui/team";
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

/** Web Desktop / Web Canvas mount of the shared Team page (spec 2789 A1), behind studio-v2 + studio-v2-team-org. */
export function ShellTeamPanel({ organizationId, onInvite }: { organizationId: string; onInvite?: () => void }) {
  const origin = useBrowserOrigin();
  const [flags] = useState(() => getShellFeatureFlagSource());
  const umbrella = useFeatureFlag(flags, "studio-v2");
  const teamOrg = useFeatureFlag(flags, "studio-v2-team-org");
  const events = useMemo(() => focusMembershipEvents(organizationId), [organizationId]);
  const client = useMemo(() => (origin ? createTeamClient(createFetchTeamTransport({ baseUrl: origin })) : null), [origin]);
  if (!client || umbrella !== true || teamOrg !== true) return null;
  return (
    <div className="mx-auto mt-6 h-[420px] max-w-2xl overflow-hidden rounded-xl border border-border/70">
      <TeamView client={client} organizationId={organizationId} events={events} {...(onInvite ? { onInvite } : {})} />
    </div>
  );
}
