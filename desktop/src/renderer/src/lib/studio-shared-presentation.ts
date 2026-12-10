// Host adapter (spec 2789 §19 journey 100.6, ENG-767): what Electron Studio's offline shared view may say, recorded
// from data this session already verified (the selected organization's Team roster, the accepted Team directory pages).
// Reads make no request. One per renderer; a change of platform, user or auth generation forgets everything.
import { createStudioSharedPresentationCache } from "@matrix-os/ui/studio";
import type { TeamClient } from "@matrix-os/ui/team";

export const desktopSharedPresentation = createStudioSharedPresentationCache();

/** The trusted core's session a record or read belongs to; null signed out. */
export function desktopSharedPresentationBinding(platformHost: string, userId: string | null, authGeneration: number): string | null {
  return platformHost && userId ? JSON.stringify([platformHost, userId, authGeneration]) : null;
}

/** The Team client with each roster page recorded for the organization it answered (the verified membership directory). */
export function withDesktopSharedPresentationMembers<T extends Pick<TeamClient, "members">>(client: T): T {
  return {
    ...client,
    members: {
      ...client.members,
      async list(input: Parameters<TeamClient["members"]["list"]>[0]) {
        const page = await client.members.list(input);
        desktopSharedPresentation.recordMembers(input.organizationId, page.organization.organizationId, page.members);
        return page;
      },
    },
  };
}
