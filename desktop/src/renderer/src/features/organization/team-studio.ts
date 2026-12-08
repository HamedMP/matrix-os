/**
 * Electron Desktop registration module for WS-11 Team (spec 2789 R-05, program D12/D13).
 * Imported once from `features/studio-registrations.ts`.
 */
import { createFetchTeamTransport, createTeamClient, registerTeamStudioWith, type ActiveOrganization, type OrgMembershipEventSource, type StudioHost } from "@matrix-os/ui/team";
import { useFeatureFlag } from "@matrix-os/ui/feature-flags";
import { useState } from "react";
import { useConnection } from "../../stores/connection";
import { useDesktopOrganizations } from "../collaboration/useDesktopOrganizations";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";

const client = createTeamClient(createFetchTeamTransport({ baseUrl: () => useConnection.getState().platformHost }));

function activeFrom(organizationId: string | null, name: string | undefined): ActiveOrganization | null {
  return organizationId ? { organizationId, name: name ?? "your organization" } : null;
}

function useActiveOrganization(): ActiveOrganization | null {
  const organizationId = useConnection((state) => state.organizationId);
  const listing = useDesktopOrganizations();
  const name = listing.state === "loaded" ? listing.organizations.find((entry) => entry.organizationId === organizationId)?.name : undefined;
  return activeFrom(organizationId, name);
}

function useInviteLinksEnabled(): boolean {
  const [flags] = useState(createDesktopFeatureFlagSource);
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
    getActiveOrganization: () => activeFrom(useConnection.getState().organizationId, undefined),
    useInviteLinksEnabled,
    events: focusEvents,
    copyText: (text) => {
      void navigator.clipboard?.writeText(text).catch((error: unknown) => {
        console.warn("[team] copy failed", error instanceof Error ? error.name : "UnknownError");
      });
    },
  });
}

// swarm-stub: StudioHost from WS-3 (D13) is not wired yet; register with a host that opens Settings › Organization.
registerTeamStudio({
  openTab: () => console.warn("[team] Studio host has no openTab yet"),
  openSettings: () => console.warn("[team] Studio host has no openSettings yet"),
});
