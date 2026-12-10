"use client";

// Host adapter (spec 2789 §19 journeys 100.7 and 100.6, ENG-767): Web Studio's Team sharing. The Inbox's invitations are
// WS-11's pending-shares source over the Clerk session's collaboration direct API, for the signed actor and the verified
// selected organization (a new source, the old API released, whenever either changes); the shared tab's pending state
// shows the same row; the offline view reads only what this session verified. Kept outside the Studio view dirs.
import { useAuth } from "@clerk/nextjs";
import { useEffect, useMemo } from "react";
import {
  StudioSharedInvitation, useStudioInboxInvitations, type StudioInboxInvitationsView, type StudioSharedHost,
} from "@matrix-os/ui/studio";
import { createTeamPendingSharesSource } from "@matrix-os/ui/team";
import { useBrowserOrigin } from "@/hooks/useBrowserOrigin";
import { useShellCollaborationApi } from "@/lib/collaboration-organization";
import { useCollaborationOrganization } from "@/lib/collaboration-organization-state";
import { webSharedPresentation, webSharedPresentationBinding } from "@/lib/studio-shared-presentation";

export interface WebStudioTeamSharing {
  invitations: StudioInboxInvitationsView | null;
  renderInvitation?: NonNullable<StudioSharedHost["renderInvitation"]>;
  offlinePresentation?: NonNullable<StudioSharedHost["offlinePresentation"]>;
}

/** `enabled`: studio_v2_team_sharing. */
export function useWebStudioTeamSharing(enabled: boolean): WebStudioTeamSharing {
  const auth = useAuth();
  const { userId, sessionId, orgId } = auth;
  const { status, organizationId: verified } = useCollaborationOrganization();
  const origin = useBrowserOrigin();
  const binding = webSharedPresentationBinding(auth);
  const organizationId = status === "member" ? verified : null;
  const scoped = Boolean(enabled && binding && userId && organizationId && orgId === organizationId);
  useEffect(() => { webSharedPresentation.bind(binding); }, [binding]);
  const api = useShellCollaborationApi(origin, scoped, JSON.stringify(["invitations", userId, sessionId, organizationId]));
  const source = useMemo(() => (api && scoped && userId && organizationId
    ? createTeamPendingSharesSource(api, { actorId: userId, organizationId }) : null), [api, scoped, userId, organizationId]);
  const view = useStudioInboxInvitations(source);
  const invitations = source ? view : null;
  return useMemo<WebStudioTeamSharing>(() => {
    if (!scoped || !binding || !organizationId) return { invitations: null };
    return {
      invitations,
      renderInvitation: (_preview, locator) => <StudioSharedInvitation view={invitations} locator={locator} />,
      offlinePresentation: (locator, organization) => (organization === organizationId
        ? webSharedPresentation.present(binding, locator, organization, invitations?.items) : null),
    };
  }, [scoped, binding, organizationId, invitations]);
}
