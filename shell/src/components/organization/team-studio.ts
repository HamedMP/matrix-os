"use client";

/**
 * Web Desktop / Web Canvas registration module for WS-11 Team (spec 2789 R-05, program D12/D13).
 * Imported once from `components/studio/studio-registrations.ts`.
 */
import { useAuth, useOrganization } from "@clerk/nextjs";
import { useFeatureFlag } from "@matrix-os/ui/feature-flags";
import { configureShareAccessRequests, configureShareAudienceLayout } from "@matrix-os/ui/share";
import { registerSettingsPage } from "@matrix-os/ui/settings";
import type { StudioHost } from "@matrix-os/ui/studio";
import { createFetchTeamTransport, createTeamClient, registerTeamStudioWith, sharedLinksSettingsPage, type ActiveOrganization, type OrgMembershipEventSource } from "@matrix-os/ui/team";
import { useEffect, useMemo, useState } from "react";
import { getShellMatrixClient, SHELL_DOCUMENT_SLOT } from "@/lib/matrix-client";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { withWebSharedPresentationMembers } from "@/lib/studio-shared-presentation";
import { useShellFlagLookup } from "../studio/use-shell-studio-flags";
import { isLocalOrganizationPreview, useDirectoryWithLocalPreview } from "./local-preview-directory";
import { openTeamShared, useWebTeamSharedDirectory } from "./team-shared-directory";
import { useRabbitTemplateLinksSource } from "./use-rabbit-template-links-source";

// 100.6: roster pages also feed the offline shared view's verified owner names (no request of their own).
const client = withWebSharedPresentationMembers(createTeamClient(createFetchTeamTransport({ baseUrl: () => window.location.origin })));
/** Last organization the pane rendered with, for rail and ⌘K handlers outside React. */
let lastActive: ActiveOrganization | null = null;

export function useTeamActiveOrganization(): ActiveOrganization | null {
  const { organization } = useOrganization();
  const { userId } = useAuth();
  const door = isLocalOrganizationPreview(userId, organization?.id);
  const { previewOrganization: preview } = useDirectoryWithLocalPreview(door);
  const organizationId = organization?.id ?? preview?.organizationId ?? null;
  const name = organization?.name ?? preview?.name ?? null;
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
  const disposeTeam = registerTeamStudioWith(host, {
    developmentPreviews: process.env.NODE_ENV === "development",
    client,
    useOwnerShareLinkSource: useRabbitTemplateLinksSource,
    useActiveOrganization: useTeamActiveOrganization,
    useEmployeeRecordComputer(organizationId) {
      const { userId, sessionId, orgId } = useAuth();
      return organizationId && orgId === organizationId && userId && sessionId
        ? { organizationId, sessionKey: sessionId, slot: SHELL_DOCUMENT_SLOT, client: getShellMatrixClient() } : null;
    },
    getActiveOrganization: () => lastActive,
    useInviteLinksEnabled,
    useSidebarFlagLookup: useShellFlagLookup,
    // ENG-767: Shared with me (shown only while studio_v2_team_sharing is on; registerTeamStudioWith gates it).
    useSharedDirectory: useWebTeamSharedDirectory,
    openShared: openTeamShared,
    events: focusEvents,
    copyText: (text) => {
      void navigator.clipboard?.writeText(text).catch((error: unknown) => {
        console.warn("[team] copy failed", error instanceof Error ? error.name : "UnknownError");
      });
    },
  });
  const disposePage = registerSettingsPage(sharedLinksSettingsPage(client, useRabbitTemplateLinksSource));
  return () => {
    disposePage();
    disposeTeam();
  };
}

/** The one-audience share dialog (spec 2789 B1, L9.1) replaces the tabbed panel behind studio_v2 + studio_v2_team_org. */
function useShareAudienceFlag(): boolean {
  const [flags] = useState(() => getShellFeatureFlagSource());
  const umbrella = useFeatureFlag(flags, "studio-v2");
  const teamOrg = useFeatureFlag(flags, "studio-v2-team-org");
  return umbrella === true && teamOrg === true;
}

configureShareAudienceLayout(useShareAudienceFlag);
configureShareAccessRequests({
  listMine: (appId) => client.apps.accessRequests.listMine(appId),
  decide: (requestId, decision, revision) => client.apps.accessRequests.decide(requestId, decision, revision),
});
