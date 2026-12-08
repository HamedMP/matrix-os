import type { TeamMember } from "@matrix-os/contracts";
import { TeamPage } from "./TeamPage.js";
import type { TeamClient } from "./team-client.js";
import { useTeamRoster, type OrgMembershipEventSource } from "./useTeamRoster.js";

/** The Team page wired to the team client: the one entry every renderer mounts. */
export function TeamView({ client, organizationId, events, onInvite, onCopyInviteLink, onMessage }: {
  client: TeamClient;
  organizationId: string;
  events?: OrgMembershipEventSource;
  onInvite?: () => void;
  onCopyInviteLink?: () => void;
  onMessage?: (member: TeamMember) => void;
}) {
  const roster = useTeamRoster({ client, organizationId, ...(events ? { events } : {}) });
  return (
    <TeamPage
      view={roster.view}
      onRetry={roster.retry}
      onLoadMore={roster.loadMore}
      onRemove={async ({ actorId, joinedAfterInviteRevoked }) => {
        if (!joinedAfterInviteRevoked) return;
        await client.members.remove({ organizationId, actorId, membershipId: joinedAfterInviteRevoked.membershipId });
        roster.retry();
      }}
      {...(onInvite ? { onInvite } : {})}
      {...(onCopyInviteLink ? { onCopyInviteLink } : {})}
      {...(onMessage ? { onMessage } : {})}
    />
  );
}
