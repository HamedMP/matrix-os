/**
 * ENG-767 / WS-11 (963bf16f74): Electron's Team › Shared with me seams. The directory is the auth-scoped collaboration
 * direct API for the trusted core's signed-in user and verified selected organization: none while signed out, while
 * membership loads, with no organization, or for another organization, and a new one (the old one released) whenever
 * the user, auth generation or organization changes. Rows open as Studio's first-class shared tab.
 */
import { useMemo } from "react";
import { openStudioShared } from "@matrix-os/ui/studio";
import type { TeamShareDirectory, TeamSharedLocator } from "@matrix-os/ui/team";
import { useDesktopCollaborationApi } from "../collaboration/DesktopCollaborationOrganization";
import { useConnection } from "../../stores/connection";

export function useDesktopTeamSharedDirectory(organizationId: string | null): TeamShareDirectory | null {
  const platformHost = useConnection((state) => state.platformHost);
  const userId = useConnection((state) => (state.status === "signed-in" ? state.userId : null));
  const authGeneration = useConnection((state) => state.authGeneration);
  const verified = useConnection((state) => (state.organizationStatus === "member" ? state.organizationId : null));
  const scoped = Boolean(userId && organizationId && verified === organizationId);
  const api = useDesktopCollaborationApi(platformHost, scoped, JSON.stringify([platformHost, userId, authGeneration, organizationId]));
  return useMemo(() => (api && scoped ? { getOrganizationShared: api.getOrganizationShared } : null), [api, scoped]);
}

/** A Team row's locator → Studio's shared tab (refused, never thrown, when invalid). */
export function openTeamShared(locator: TeamSharedLocator): void {
  openStudioShared(locator);
}
