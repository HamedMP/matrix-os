import { useAuth } from "@clerk/clerk-expo";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";
import { useRef } from "react";
import {
  MOBILE_SHARING_ERRORS,
  mobileInvitationView,
  teamSharingErrorText,
  sharedWithMeGroups,
  type MobileDiscoveryItem,
  type MobileInvitationDecision,
  type MobileInvitationView,
  type MobileSharingLabels,
} from "@matrix-os/contracts/mobile";

import { notifyCollaborationDiscoveryChanged } from "@/lib/collaboration-events";
// ENG-767 §19: phones read and decide invitations only. Nothing here imports a content,
// discussion, AI, terminal-control or member-management call from the request module.
import {
  acceptCollaborationGrant,
  acceptCollaborationInvitation,
  declineCollaborationInvitation,
  fetchCollaborationInbox,
  fetchSharedCollaborations,
  hydrateCollaborationDiscovery,
} from "@/lib/requests/collaboration";

export const TEAM_INBOX_KEY = ["team-sharing", "inbox"] as const;
export const TEAM_SHARED_KEY = ["team-sharing", "shared"] as const;

/** Owner names come from invitations already seen; a computer the phone cannot name reads generically. */
function labelsFrom(items: readonly MobileDiscoveryItem[]): MobileSharingLabels {
  const owners = new Map<string, string>();
  for (const item of items) if (item.status === "invited" && item.resource) owners.set(item.ownerId, item.resource.owner.displayName);
  return { owner: (ownerId) => owners.get(ownerId) ?? null, computer: () => null, organization: () => null };
}

function useToken() {
  const { getToken } = useAuth();
  const ref = useRef(getToken);
  ref.current = getToken;
  return async () => {
    const token = await ref.current();
    if (!token) throw new Error(MOBILE_SHARING_ERRORS.signIn);
    return token;
  };
}

async function readDirectory(token: string, read: typeof fetchCollaborationInbox): Promise<MobileDiscoveryItem[]> {
  const page = await read(token);
  return hydrateCollaborationDiscovery(token, page.items);
}

/** Figma 100.10 frame 1: pending invitations and first-open team grants, with their decisions. */
export function useTeamInvitations() {
  const token = useToken();
  const queryClient = useQueryClient();
  const inbox = useQuery({ queryKey: TEAM_INBOX_KEY, queryFn: async () => readDirectory(await token(), fetchCollaborationInbox), staleTime: 30_000 });
  const items = inbox.data ?? [];
  const labels = labelsFrom(items);
  const views = items.map((item) => mobileInvitationView(item, labels)).filter((view): view is MobileInvitationView => view !== null);
  // Set synchronously, so a second tap in the same frame sees it (React state would not have updated yet).
  const inFlight = useRef(false);
  const decide = useMutation({
    mutationFn: async ({ view, choice }: { view: MobileInvitationView; choice: "accept" | "decline" }) => {
      const decision: MobileInvitationDecision | null = view.decision;
      if (!decision) throw new Error(MOBILE_SHARING_ERRORS.homeOffline);
      const value = await token();
      const item = items.find((entry) => (entry.status === "invited" ? entry.invitationId : entry.status === "organization_pending" ? entry.grantId : null) === view.key);
      if (!item) throw new Error(MOBILE_SHARING_ERRORS.gone);
      if (decision.kind === "grant") {
        if (choice === "decline") throw new Error(MOBILE_SHARING_ERRORS.grantDecline);
        await acceptCollaborationGrant(value, decision.scopeId, decision.grantId);
        return item.scopeId;
      }
      const act = choice === "accept" ? acceptCollaborationInvitation : declineCollaborationInvitation;
      await act(value, item.scopeId, decision.invitationId, decision.expectedRevision, randomUUID());
      return item.scopeId;
    },
    onError: (error) => {
      console.warn("[team-sharing] decision failed", error instanceof Error ? error.name : "UnknownError");
    },
    onSettled: () => {
      inFlight.current = false;
      notifyCollaborationDiscoveryChanged();
      void queryClient.invalidateQueries({ queryKey: ["team-sharing"] });
    },
  });
  return {
    views,
    loading: inbox.isLoading,
    failed: inbox.isError,
    refresh: () => inbox.refetch(),
    /** One decision at a time: a second tap while one is in flight does nothing. */
    decide: (view: MobileInvitationView, choice: "accept" | "decline") => {
      if (inFlight.current) return;
      inFlight.current = true;
      decide.mutate({ view, choice });
    },
    deciding: decide.isPending ? decide.variables?.view.key ?? null : null,
    acceptedScopeId: decide.isSuccess && decide.variables?.choice === "accept" ? decide.data : null,
    error: teamSharingErrorText(decide.error),
  };
}

/** Figma 100.10 frame 2: accepted items by owner and computer. */
export function useSharedWithMe() {
  const token = useToken();
  const shared = useQuery({ queryKey: TEAM_SHARED_KEY, queryFn: async () => readDirectory(await token(), fetchSharedCollaborations), staleTime: 30_000 });
  const inbox = useQuery({ queryKey: TEAM_INBOX_KEY, queryFn: async () => readDirectory(await token(), fetchCollaborationInbox), staleTime: 30_000 });
  const items = shared.data ?? [];
  return {
    groups: sharedWithMeGroups(items, labelsFrom([...(inbox.data ?? []), ...items])),
    loading: shared.isLoading,
    failed: shared.isError,
    refresh: () => shared.refetch(),
  };
}
