/**
 * Electron Desktop registration module for WS-11 Team (spec 2789 R-05, program D12/D13).
 * Imported once from `features/studio-registrations.ts`.
 */
import { createFetchTeamTransport, createTeamClient, registerTeamStudioWith, type ActiveOrganization, type OrgMembershipEventSource } from "@matrix-os/ui/team";
import { useFeatureFlag } from "@matrix-os/ui/feature-flags";
import { configureShareAccessRequests, configureShareAudienceLayout } from "@matrix-os/ui/share";
import type { StudioHost } from "@matrix-os/ui/studio";
import { useMemo, useState } from "react";
import { createSessionMatrixClient } from "../../lib/matrix-client";
import { withDesktopSharedPresentationMembers } from "../../lib/studio-shared-presentation";
import { useConnection } from "../../stores/connection";
import { bundledDesktopIconForPath } from "../desktop-shell/bundled-desktop-icon";
import { useDesktopOrganizations } from "../collaboration/useDesktopOrganizations";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";
import { useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";
import { openTeamShared, useDesktopTeamSharedDirectory } from "./team-shared-directory";

// 100.6: roster pages also feed the offline shared view's verified owner names (no request of their own).
const client = withDesktopSharedPresentationMembers(createTeamClient(createFetchTeamTransport({ baseUrl: () => useConnection.getState().platformHost })));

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
    developmentPreviews: import.meta.env.DEV,
    client,
    useActiveOrganization,
    useEmployeeRecordComputer(organizationId) {
      const orgId = useConnection(state => state.organizationId);
      const api = useConnection(state => state.api);
      const status = useConnection(state => state.status);
      const runtimeSlot = useConnection(state => state.runtimeSlot);
      const authGeneration = useConnection(state => state.authGeneration);
      const client = useMemo(() => api && status === "signed-in" ? createSessionMatrixClient(api, { runtimeSlot, authGeneration }) : null,
        [api, status, runtimeSlot, authGeneration]);
      return organizationId && orgId === organizationId && client
        ? { organizationId, client, slot: runtimeSlot, bundledIconForPath: bundledDesktopIconForPath, sessionKey: String(authGeneration) } : null;
    },
    getActiveOrganization: () => activeFrom(useConnection.getState().organizationId, undefined),
    useInviteLinksEnabled,
    useSidebarFlagLookup: useDesktopFlagLookup,
    // ENG-767: Shared with me (shown only while studio_v2_team_sharing is on; registerTeamStudioWith gates it).
    useSharedDirectory: useDesktopTeamSharedDirectory,
    openShared: openTeamShared,
    events: focusEvents,
    copyText: (text) => {
      void navigator.clipboard?.writeText(text).catch((error: unknown) => {
        console.warn("[team] copy failed", error instanceof Error ? error.name : "UnknownError");
      });
    },
  });
}

/** The one-audience share dialog (spec 2789 B1, L9.1) replaces the tabbed panel behind studio_v2 + studio_v2_team_org. */
function useShareAudienceFlag(): boolean {
  const [flags] = useState(() => createDesktopFeatureFlagSource());
  const umbrella = useFeatureFlag(flags, "studio-v2");
  const teamOrg = useFeatureFlag(flags, "studio-v2-team-org");
  return umbrella === true && teamOrg === true;
}

configureShareAudienceLayout(useShareAudienceFlag);
configureShareAccessRequests({
  listMine: (appId) => client.apps.accessRequests.listMine(appId),
  decide: (requestId, decision, revision) => client.apps.accessRequests.decide(requestId, decision, revision),
});
