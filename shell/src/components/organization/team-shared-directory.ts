"use client";

/**
 * ENG-767 / WS-11 (963bf16f74): Web's Team › Shared with me seams. The directory is the auth-scoped collaboration
 * direct API for the Clerk session's selected organization: none while signed out, with no organization, or for an
 * organization the session has not selected, and a new one (the old one released) whenever the user, session or
 * organization changes. Rows open as Studio's first-class shared tab.
 */
import { useAuth } from "@clerk/nextjs";
import { useMemo } from "react";
import { openStudioShared } from "@matrix-os/ui/studio";
import type { TeamShareDirectory, TeamSharedLocator } from "@matrix-os/ui/team";
import { useBrowserOrigin } from "@/hooks/useBrowserOrigin";
import { useShellCollaborationApi } from "@/lib/collaboration-organization";

export function useWebTeamSharedDirectory(organizationId: string | null): TeamShareDirectory | null {
  const { isSignedIn, userId, sessionId, orgId } = useAuth();
  const origin = useBrowserOrigin();
  const scoped = Boolean(isSignedIn && userId && sessionId && organizationId && orgId === organizationId);
  const api = useShellCollaborationApi(origin, scoped, JSON.stringify([userId, sessionId, organizationId]));
  return useMemo(() => (api && scoped ? { getOrganizationShared: api.getOrganizationShared } : null), [api, scoped]);
}

/** A Team row's locator → Studio's shared tab (refused, never thrown, when invalid). */
export function openTeamShared(locator: TeamSharedLocator): void {
  openStudioShared(locator);
}
