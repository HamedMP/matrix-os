/**
 * WS-11's `ShareLinkSource`: active team invite links for the active organization (spec 2789
 * R-27). A member (403) or a closed gate has none, which is an empty list, not "Unavailable".
 */
import type { ShareLink } from "@matrix-os/contracts";
import type { ShareLinkSource } from "../share/share-link-sources.js";
import { TeamClientError, type TeamClient } from "./team-client.js";

export function createInviteLinkShareSource(input: { client: TeamClient; getOrganizationId(): string | null }): ShareLinkSource {
  return {
    id: "team-invite-links",
    kind: "invite_link",
    label: "Team invite links",
    flag: "studio_v2_team_org",
    async list() {
      const organizationId = input.getOrganizationId();
      if (!organizationId) return { links: [] };
      try {
        const invites = await input.client.invites.list(organizationId);
        const links: ShareLink[] = invites.flatMap((invite) => invite.kind === "link" && invite.status === "pending" ? [{
          kind: "invite_link" as const,
          id: invite.inviteId,
          title: invite.label,
          subtitle: `Team invite · ${invite.role === "org:admin" ? "Admin" : "Member"} · ${invite.uses} of ${invite.maxUses} used`,
          access: invite.requireApproval ? "Admin approves joins" : "Anyone with the link",
          expiresAt: invite.expiresAt,
          views: null,
        }] : []);
        return { links };
      } catch (error: unknown) {
        if (error instanceof TeamClientError && (error.kind === "forbidden" || error.kind === "unavailable")) return { links: [] };
        throw error;
      }
    },
    async revoke(id) {
      const organizationId = input.getOrganizationId();
      if (!organizationId) throw new TeamClientError("not_found");
      await input.client.invites.revoke(organizationId, id);
    },
  };
}
