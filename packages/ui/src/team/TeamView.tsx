import type { TeamMember } from "@matrix-os/contracts";
import { TeamPage } from "./TeamPage.js";
import type { TeamClient } from "./team-client.js";
import { useTeamRoster, type OrgMembershipEventSource } from "./useTeamRoster.js";

/** The Team page wired to the team client: the one entry every renderer mounts. */
export function TeamView({ client, organizationId, events, onInvite, onCopyInviteLink, onMessage, studio = false }: {
  client: TeamClient;
  studio?: boolean;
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
      studio={studio}
      onRetry={roster.retry}
      onLoadMore={roster.loadMore}
      {...(onInvite ? { onInvite } : {})}
      {...(onCopyInviteLink ? { onCopyInviteLink } : {})}
      {...(onMessage ? { onMessage } : {})}
    />
  );
}
