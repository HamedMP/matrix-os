import { useEffect } from "react";
import { useRouter } from "expo-router";

import { useTeamInvitations } from "@/lib/team-sharing/use-team-sharing";
import { TeamInvitations } from "./TeamInvitations";

/** The Inbox's Invitations section. After Accept, Shared with me opens with the item noted (100.10 frames 1 → 2). */
export function InboxInvitations() {
  const router = useRouter();
  const invitations = useTeamInvitations();
  const accepted = invitations.acceptedScopeId;
  useEffect(() => {
    if (accepted) router.push({ pathname: "/(studio)/shared", params: { added: accepted } } as never);
  }, [accepted, router]);
  return <TeamInvitations views={invitations.views} deciding={invitations.deciding} error={invitations.error} onDecide={invitations.decide} />;
}
