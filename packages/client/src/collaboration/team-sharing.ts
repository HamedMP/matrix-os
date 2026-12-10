/** Team metadata paths used with the platform directory and existing possession-bound owner transport. */
export const teamSharingPaths = {
  directory(kind: "inbox" | "shared", cursor?: string): string {
    const query = new URLSearchParams({ limit: "50" });
    if (cursor) query.set("cursor", cursor);
    return `/api/collaboration/${kind}?${query}`;
  },
  scope(scopeId: string): string {
    return `/api/collaboration/scopes/${encodeURIComponent(scopeId)}`;
  },
  invitation(invitationId: string, action?: "accept" | "decline"): string {
    const base = `/api/collaboration/invitations/${encodeURIComponent(invitationId)}`;
    return action ? `${base}/${action}` : base;
  },
  acceptGrant(scopeId: string, grantId: string): string {
    return `/api/collaboration/scopes/${encodeURIComponent(scopeId)}/grants/${encodeURIComponent(grantId)}/accept`;
  },
};
