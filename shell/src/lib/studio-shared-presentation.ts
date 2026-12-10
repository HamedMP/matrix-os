"use client";

// Host adapter (spec 2789 §19 journey 100.6, ENG-767): what Web Studio's offline shared view may say, recorded from data
// this session already verified (the selected organization's Team roster, the accepted Team directory pages). Reads make
// no request. One per document; a session change forgets everything.
import { createStudioSharedPresentationCache } from "@matrix-os/ui/studio";
import type { TeamClient } from "@matrix-os/ui/team";

export const webSharedPresentation = createStudioSharedPresentationCache();

/** The Clerk session a record or read belongs to; null signed out. */
export function webSharedPresentationBinding(auth: { isSignedIn?: boolean | undefined; userId?: string | null | undefined; sessionId?: string | null | undefined }): string | null {
  return auth.isSignedIn && auth.userId && auth.sessionId ? JSON.stringify([auth.userId, auth.sessionId]) : null;
}

/** The Team client with each roster page recorded for the organization it answered (the verified membership directory). */
export function withWebSharedPresentationMembers<T extends Pick<TeamClient, "members">>(client: T): T {
  return {
    ...client,
    members: {
      ...client.members,
      async list(input: Parameters<TeamClient["members"]["list"]>[0]) {
        const page = await client.members.list(input);
        webSharedPresentation.recordMembers(input.organizationId, page.organization.organizationId, page.members);
        return page;
      },
    },
  };
}
