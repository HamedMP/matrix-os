"use client";

import { useEffect, useState } from "react";
import type { MobileSharedRow } from "@matrix-os/contracts/mobile";

import { useMobileShellStore } from "@/stores/mobile-shell-store";
import { useWebTeamSharing } from "./use-web-team-sharing";
import { WebSharedItem, WebSharedWithMe, WebTeamInvitations } from "./WebTeamSharing";

/** Inbox › Invitations. After Accept, More › Shared with me opens with the item noted (100.10 frames 1 → 2). */
export function WebInboxInvitations() {
  const sharing = useWebTeamSharing();
  const openSharedWithMe = useMobileShellStore((state) => state.openSharedWithMe);
  const accepted = sharing.acceptedScopeId;
  useEffect(() => {
    if (accepted) openSharedWithMe(accepted);
  }, [accepted, openSharedWithMe]);
  return <WebTeamInvitations views={sharing.views} deciding={sharing.deciding} error={sharing.error} onDecide={sharing.decide} />;
}

/** More › Shared with me, and a shared item opened from it, read only. */
export function WebSharedWithMeScreen({ added, onBack }: { added: string | null; onBack: () => void }) {
  const sharing = useWebTeamSharing();
  const [open, setOpen] = useState<{ row: MobileSharedRow; where: string } | null>(null);
  if (open) return <WebSharedItem row={open.row} where={open.where} onBack={() => setOpen(null)} />;
  const justAdded = added ? sharing.groups.flatMap((group) => group.rows).find((row) => row.scopeId === added)?.title ?? null : null;
  return (
    <WebSharedWithMe
      groups={sharing.groups}
      loading={sharing.sharedLoading}
      failed={sharing.sharedFailed}
      justAdded={justAdded}
      onRetry={sharing.refreshShared}
      onBack={onBack}
      onOpen={(row, group) => setOpen({ row, where: `${group.owner} · ${group.computer}` })}
    />
  );
}
