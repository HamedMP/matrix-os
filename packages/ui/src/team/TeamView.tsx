import type { ReactNode } from "react";
import type { TeamMember } from "@matrix-os/contracts";
import { TeamPage } from "./TeamPage.js";
import type { TeamClient } from "./team-client.js";
import { useTeamRoster, type OrgMembershipEventSource } from "./useTeamRoster.js";

/** The Team page wired to the team client: the one entry every renderer mounts. */
export function TeamView({ client, organizationId, events, onInvite, onCopyInviteLink, onMessage, employeePanel, studio = false }: {
  client: TeamClient;
  studio?: boolean;
  employeePanel?: ReactNode;
  organizationId: string;
  events?: OrgMembershipEventSource;
  onInvite?: () => void;
  onCopyInviteLink?: () => void;
  onMessage?: (member: TeamMember) => void;
}) {
  const roster = useTeamRoster({ client, organizationId, ...(events ? { events } : {}) });
  if (employeePanel && roster.view.kind !== "roster") return <div className="team-page team-employee-fallback"><TeamPage view={roster.view} onRetry={roster.retry} studio={studio} {...(onInvite ? { onInvite } : {})} {...(onCopyInviteLink ? { onCopyInviteLink } : {})} />{employeePanel}</div>;
  return (
    <TeamPage
      aside={employeePanel}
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
