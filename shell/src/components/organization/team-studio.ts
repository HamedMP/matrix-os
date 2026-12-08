"use client";

/**
 * Web Desktop / Web Canvas registration module for WS-11 Team (spec 2789 R-05, program D12/D13).
 * Imported once from `components/studio/studio-registrations.ts`.
 */
import { useOrganization } from "@clerk/nextjs";
import { useFeatureFlag } from "@matrix-os/ui/feature-flags";
import { createFetchTeamTransport, createTeamClient, registerTeamStudioWith, type ActiveOrganization, type OrgMembershipEventSource, type StudioHost } from "@matrix-os/ui/team";
import { useEffect, useMemo, useState } from "react";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";

const client = createTeamClient(createFetchTeamTransport({ baseUrl: () => window.location.origin }));
/** Last organization the pane rendered with, for rail and ⌘K handlers outside React. */
let lastActive: ActiveOrganization | null = null;

function useActiveOrganization(): ActiveOrganization | null {
  const { organization } = useOrganization();
  const organizationId = organization?.id ?? null;
  const name = organization?.name ?? null;
  useEffect(() => {
    lastActive = organizationId ? { organizationId, name: name ?? "your organization" } : null;
  }, [organizationId, name]);
  return useMemo(() => (organizationId ? { organizationId, name: name ?? "your organization" } : null), [organizationId, name]);
}

function useInviteLinksEnabled(): boolean {
  const [flags] = useState(() => getShellFeatureFlagSource());
  return useFeatureFlag(flags, "team-invite-links") === true;
}

/** swarm-stub: org.membership.changed from the WS-2 platform stream; refresh on window focus until then. */
function focusEvents(organizationId: string): OrgMembershipEventSource {
  return {
    subscribe(listener) {
      const onFocus = () => listener({ organizationId, membershipEpoch: Number.MAX_SAFE_INTEGER });
      window.addEventListener("focus", onFocus);
      return () => window.removeEventListener("focus", onFocus);
    },
  };
}

export function registerTeamStudio(host: StudioHost): () => void {
  return registerTeamStudioWith(host, {
    client,
    useActiveOrganization,
    getActiveOrganization: () => lastActive,
    useInviteLinksEnabled,
    events: focusEvents,
    copyText: (text) => {
      void navigator.clipboard?.writeText(text).catch((error: unknown) => {
        console.warn("[team] copy failed", error instanceof Error ? error.name : "UnknownError");
      });
    },
  });
}

// swarm-stub: StudioHost from WS-3 (D13) is not wired yet.
registerTeamStudio({
  openTab: () => console.warn("[team] Studio host has no openTab yet"),
  openSettings: () => console.warn("[team] Studio host has no openSettings yet"),
});
