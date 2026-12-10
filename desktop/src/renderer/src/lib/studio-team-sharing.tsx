// Host adapter (spec 2789 §19 journeys 100.7 and 100.6, ENG-767): Electron Studio's Team sharing. The Inbox's
// invitations are WS-11's pending-shares source over the renderer's collaboration direct API, for the trusted core's
// signed-in user and verified selected organization (a new source, the old API released, whenever the platform, user,
// auth generation or organization changes); the shared tab's pending state shows the same row; the offline view reads
// only what this session verified. Kept outside features/studio so the view-import ratchet holds.
import { useEffect, useMemo } from "react";
import {
  StudioSharedInvitation, useStudioInboxInvitations, type StudioInboxInvitationsView, type StudioSharedHost,
} from "@matrix-os/ui/studio";
import { createTeamPendingSharesSource } from "@matrix-os/ui/team";
import { useDesktopCollaborationApi } from "../features/collaboration/DesktopCollaborationOrganization";
import { useConnection } from "../stores/connection";
import { desktopSharedPresentation, desktopSharedPresentationBinding } from "./studio-shared-presentation";

export interface DesktopStudioTeamSharing {
  invitations: StudioInboxInvitationsView | null;
  renderInvitation?: NonNullable<StudioSharedHost["renderInvitation"]>;
  offlinePresentation?: NonNullable<StudioSharedHost["offlinePresentation"]>;
}

/** `enabled`: studio_v2_team_sharing. */
export function useDesktopStudioTeamSharing(enabled: boolean): DesktopStudioTeamSharing {
  const platformHost = useConnection((state) => state.platformHost);
  const userId = useConnection((state) => (state.status === "signed-in" ? state.userId : null));
  const authGeneration = useConnection((state) => state.authGeneration);
  const organizationId = useConnection((state) => (state.organizationStatus === "member" ? state.organizationId : null));
  const binding = desktopSharedPresentationBinding(platformHost, userId, authGeneration);
  const scoped = Boolean(enabled && binding && userId && organizationId);
  useEffect(() => { desktopSharedPresentation.bind(binding); }, [binding]);
  const api = useDesktopCollaborationApi(platformHost, scoped, JSON.stringify(["invitations", platformHost, userId, authGeneration, organizationId]));
  const source = useMemo(() => (api && scoped && userId && organizationId
    ? createTeamPendingSharesSource(api, { actorId: userId, organizationId }) : null), [api, scoped, userId, organizationId]);
  const view = useStudioInboxInvitations(source);
  const invitations = source ? view : null;
  return useMemo<DesktopStudioTeamSharing>(() => {
    if (!scoped || !binding || !organizationId) return { invitations: null };
    return {
      invitations,
      renderInvitation: (_preview, locator) => <StudioSharedInvitation view={invitations} locator={locator} />,
      offlinePresentation: (locator, organization) => (organization === organizationId
        ? desktopSharedPresentation.present(binding, locator, organization, invitations?.items) : null),
    };
  }, [scoped, binding, organizationId, invitations]);
}
