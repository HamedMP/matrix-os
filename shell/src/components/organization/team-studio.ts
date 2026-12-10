"use client";

/**
 * Web Desktop / Web Canvas registration module for WS-11 Team (spec 2789 R-05, program D12/D13).
 * Imported once from `components/studio/studio-registrations.ts`.
 */
import { useAuth, useOrganization } from "@clerk/nextjs";
import { useFeatureFlag } from "@matrix-os/ui/feature-flags";
import { configureShareAccessRequests, configureShareAudienceLayout } from "@matrix-os/ui/share";
import type { StudioHost } from "@matrix-os/ui/studio";
import { createFetchTeamTransport, createTeamClient, registerTeamStudioWith, type ActiveOrganization, type OrgMembershipEventSource } from "@matrix-os/ui/team";
import { useEffect, useMemo, useState } from "react";
import { getShellMatrixClient, SHELL_DOCUMENT_SLOT } from "@/lib/matrix-client";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { useShellFlagLookup } from "../studio/use-shell-studio-flags";
import { useShellOrganizationsFor } from "./useShellOrganizations";

const client = createTeamClient(createFetchTeamTransport({ baseUrl: () => window.location.origin }));
/** Last organization the pane rendered with, for rail and ⌘K handlers outside React. */
let lastActive: ActiveOrganization | null = null;

/** Same scope Settings › Organization uses on the local preview door, so both read one directory. */
const LOCAL_PREVIEW_SCOPE = "local-preview-directory";

/**
 * The local dev door (MATRIX_DEV_APP_AUTH_BYPASS with insecure dev auth, marked on <html> by app/layout.tsx) on a
 * loopback host: Clerk never loads there and the platform authenticates the read (as in Settings › Organization).
 */
function isLocalPreviewDoor(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.matrixDevOwnerInventory === "1"
    && ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
}

/**
 * Team's organization: Clerk's active org. Only on the local dev door with no Clerk user, the first organization the
 * platform lists (t14m 03:5x, dev org fixture); with Clerk loaded the platform list is never read.
 */
export function useTeamActiveOrganization(): ActiveOrganization | null {
  const { organization } = useOrganization();
  const { userId } = useAuth();
  const door = !userId && !organization && isLocalPreviewDoor();
  const listing = useShellOrganizationsFor(door ? LOCAL_PREVIEW_SCOPE : null);
  const preview = door && listing.state === "loaded" ? listing.organizations[0] ?? null : null;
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
  return registerTeamStudioWith(host, {
    developmentPreviews: process.env.NODE_ENV === "development",
    client,
    useActiveOrganization: useTeamActiveOrganization,
    useEmployeeRecordComputer(organizationId) {
      const { userId, sessionId, orgId } = useAuth();
      return organizationId && orgId === organizationId && userId && sessionId
        ? { organizationId, sessionKey: sessionId, slot: SHELL_DOCUMENT_SLOT, client: getShellMatrixClient() } : null;
    },
    getActiveOrganization: () => lastActive,
    useInviteLinksEnabled,
    useSidebarFlagLookup: useShellFlagLookup,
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
