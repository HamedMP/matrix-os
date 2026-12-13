"use client";

import { SharedChatPanel } from "@matrix-os/ui";
import { useBrowserOrigin } from "@/hooks/useBrowserOrigin";
import { useShellAuthIdentity } from "@/lib/shell-auth-identity";
import { useCollaborationOrganization } from "@/lib/collaboration-organization-state";
import { useShellCollaborationApi } from "@/lib/collaboration-organization";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";

const e2eBypass = process.env.NEXT_PUBLIC_E2E_TEST_BYPASS === "1";
const COLLABORATION_LAYERS = { dialog: SHELL_Z_INDEX.appDialog, popover: SHELL_Z_INDEX.popover };

/**
 * Web's mountable shared Chat (spec 2789 §19, 100.4 / 100.9): the shared conversation for one scope. `role` is the
 * Studio gate's verified role and decides what the composer offers (it can only lower the panel's own read; the server
 * still enforces every write). `onUnavailable` fires when the conversation's stream reports the scope gone. Team notes
 * are read in the conversation itself, so this view has no separate Discussion panel (WS-11).
 */
export function SharedChatView({ scopeId, role, onUnavailable }: {
  scopeId: string;
  role: "viewer" | "editor" | "owner";
  onUnavailable?: () => void;
}) {
  const { isLoaded, userId } = useShellAuthIdentity();
  const browserOrigin = useBrowserOrigin();
  const { status: organizationStatus, organizationId } = useCollaborationOrganization();
  const actorId = userId ?? (e2eBypass ? "user_e2e" : null);
  const api = useShellCollaborationApi(browserOrigin, Boolean(actorId) && organizationStatus !== "none",
    JSON.stringify([browserOrigin, actorId, organizationId]));
  if (organizationStatus === "none") {
    return <div role="alert" className="m-auto max-w-lg rounded-2xl border p-8 text-center">
      Organization sharing is no longer available for this account.
    </div>;
  }
  if ((!isLoaded && !e2eBypass) || !browserOrigin || (actorId && !api)) {
    return <p role="status" className="p-8">Loading shared Chat…</p>;
  }
  if (!actorId || !api) {
    return <div role="alert" className="m-auto max-w-lg rounded-2xl border p-8 text-center">
      Shared Chats require an authenticated Matrix account.
    </div>;
  }
  return <div data-slot="studio-shared-chat" className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
    <SharedChatPanel api={api} actorId={actorId} runtimeId="platform" scopeId={scopeId} accessRole={role}
      layers={COLLABORATION_LAYERS} onUnavailable={onUnavailable} discussionPanel={false} />
  </div>;
}
