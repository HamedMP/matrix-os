"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  MOBILE_SHARING_ERRORS,
  mobileInvitationView,
  teamSharingErrorText,
  sharedWithMeGroups,
  type MobileDiscoveryItem,
  type MobileInvitationView,
  type MobileSharingLabels,
} from "@matrix-os/contracts/mobile";
import { notifyCollaborationDiscoveryChanged } from "@matrix-os/ui";

import { createShellCollaborationApi, releaseShellCollaborationApi } from "@/lib/collaboration";
import { createWebMobileTeamSharing, type WebMobileTeamSharing } from "./web-team-sharing";

const KEY = ["web-team-sharing"] as const;

/** One direct API per page origin, released on unmount (the shell keeps a bounded, counted set). */
function useSharing(): WebMobileTeamSharing | null {
  const [sharing, setSharing] = useState<WebMobileTeamSharing | null>(null);
  useEffect(() => {
    const api = createShellCollaborationApi(window.location.origin);
    setSharing(createWebMobileTeamSharing(api));
    return () => releaseShellCollaborationApi(api);
  }, []);
  return sharing;
}

function labelsFrom(items: readonly MobileDiscoveryItem[]): MobileSharingLabels {
  const owners = new Map<string, string>();
  for (const item of items) if (item.status === "invited" && item.resource) owners.set(item.ownerId, item.resource.owner.displayName);
  return { owner: (ownerId) => owners.get(ownerId) ?? null, computer: () => null, organization: () => null };
}

/** Figma 100.10 frames 1 and 2 on Web Mobile: invitations with their decisions, and Shared with me. */
export function useWebTeamSharing() {
  const sharing = useSharing();
  const queryClient = useQueryClient();
  const inbox = useQuery({ queryKey: [...KEY, "inbox"], queryFn: () => sharing!.inbox(), enabled: sharing !== null, staleTime: 30_000 });
  const shared = useQuery({ queryKey: [...KEY, "shared"], queryFn: () => sharing!.shared(), enabled: sharing !== null, staleTime: 30_000 });
  const inboxItems = inbox.data;
  const sharedItems = shared.data;
  const labels = useMemo(() => labelsFrom([...(inboxItems ?? []), ...(sharedItems ?? [])]), [inboxItems, sharedItems]);
  const views = useMemo(
    () => (inboxItems ?? []).map((item) => mobileInvitationView(item, labels)).filter((view): view is MobileInvitationView => view !== null),
    [inboxItems, labels],
  );
  const groups = useMemo(() => sharedWithMeGroups(sharedItems ?? [], labels), [sharedItems, labels]);
  // Set synchronously, so a second tap in the same frame sees it (React state would not have updated yet).
  const inFlight = useRef(false);
  const decision = useMutation({
    mutationFn: async ({ view, choice }: { view: MobileInvitationView; choice: "accept" | "decline" }) => {
      if (!sharing || !view.decision) throw new Error(MOBILE_SHARING_ERRORS.homeOffline);
      await sharing.decide(view.decision, choice, crypto.randomUUID());
      return view.decision.kind === "grant" ? view.decision.scopeId : (inboxItems ?? []).find((item) => item.status === "invited" && item.invitationId === view.key)?.scopeId ?? null;
    },
    onError: (error) => {
      console.warn("[team-sharing] decision failed", error instanceof Error ? error.name : "UnknownError");
    },
    onSettled: () => {
      inFlight.current = false;
      notifyCollaborationDiscoveryChanged();
      void queryClient.invalidateQueries({ queryKey: KEY });
    },
  });
  return {
    views,
    groups,
    sharedLoading: shared.isLoading,
    sharedFailed: shared.isError,
    refreshShared: () => void shared.refetch(),
    /** One decision at a time: a second tap while one is in flight does nothing. */
    decide: (view: MobileInvitationView, choice: "accept" | "decline") => {
      if (inFlight.current) return;
      inFlight.current = true;
      decision.mutate({ view, choice });
    },
    deciding: decision.isPending ? decision.variables?.view.key ?? null : null,
    acceptedScopeId: decision.isSuccess && decision.variables?.choice === "accept" ? decision.data : null,
    error: teamSharingErrorText(decision.error),
  };
}
