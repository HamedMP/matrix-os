"use client";

import { ChatCollaboration, StudioTeamTerminal, type StudioTeamTerminalTarget } from "@matrix-os/ui";
import { useBrowserOrigin } from "@/hooks/useBrowserOrigin";
import { useShellAuthIdentity } from "@/lib/shell-auth-identity";
import { useCollaborationOrganization } from "@/lib/collaboration-organization-state";
import { useShellCollaborationApi } from "@/lib/collaboration-organization";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";

const e2eBypass = process.env.NEXT_PUBLIC_E2E_TEST_BYPASS === "1";
const COLLABORATION_LAYERS = { dialog: SHELL_Z_INDEX.appDialog, popover: SHELL_Z_INDEX.popover };

async function createViewport() {
  const { Terminal } = await import("@xterm/xterm");
  return new Terminal({ disableStdin: true, fontFamily: "monospace" });
}

export function ShellSharedTerminal({ scopeId, team, onIncarnation }: {
  scopeId: string;
  team?: StudioTeamTerminalTarget;
  onIncarnation?(incarnation: string): void;
}) {
  const { isLoaded, userId } = useShellAuthIdentity();
  const browserOrigin = useBrowserOrigin();
  const { status: organizationStatus, organizationId } = useCollaborationOrganization();
  const actorId = userId ?? (e2eBypass ? "user_e2e" : null);
  const api = useShellCollaborationApi(browserOrigin, Boolean(actorId) && organizationStatus !== "none",
    JSON.stringify([browserOrigin, actorId, organizationId]));

  if ((!isLoaded && !e2eBypass) || !browserOrigin) {
    return <p role="status" className="p-8">Loading shared terminal…</p>;
  }
  // Same rule as shared Chats: without an organization (always the case on
  // self-hosted computers) there is nothing to share the terminal through.
  if (organizationStatus === "none") {
    return <div role="alert" className="m-auto max-w-lg rounded-2xl border p-8 text-center">
      Organization sharing is no longer available for this account.
    </div>;
  }
  if (!actorId) {
    return <div role="alert" className="m-auto max-w-lg rounded-2xl border p-8 text-center">
      Shared terminals require an authenticated Matrix account.
    </div>;
  }
  if (team && (team.scopeId !== scopeId || (organizationId && team.organizationId !== organizationId))) {
    return <p role="alert" className="p-8">Shared terminal unavailable.</p>;
  }
  if (!api) return <p role="status" className="p-8">Loading shared terminal…</p>;
  return <div data-slot="native-shared-terminal" className="flex min-h-0 flex-1 overflow-hidden">
    {team
      ? <StudioTeamTerminal client={api.direct} target={team} actorId={actorId}
        createViewport={createViewport} onIncarnation={onIncarnation} />
      : <ChatCollaboration view={{ kind: "terminal", scopeId }} api={api} actorId={actorId} layers={COLLABORATION_LAYERS} />}
  </div>;
}
