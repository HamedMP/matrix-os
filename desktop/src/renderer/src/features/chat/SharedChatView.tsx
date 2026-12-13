import { SharedChatPanel } from "@matrix-os/ui";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { useConnection } from "../../stores/connection";
import { useDesktopCollaborationApi } from "../collaboration/DesktopCollaborationOrganization";

const COLLABORATION_LAYERS = { dialog: DESKTOP_Z_INDEX.dialog, popover: DESKTOP_Z_INDEX.popover };

/**
 * Electron's mountable shared Chat (spec 2789 §19, 100.4 / 100.9): the shared conversation for one scope. `role` is the
 * Studio gate's verified role and decides what the composer offers (it can only lower the panel's own read; the server
 * still enforces every write). `onUnavailable` fires when the conversation's stream reports the scope gone. Team notes
 * are read in the conversation itself, so this view has no separate Discussion panel (WS-11).
 */
export function SharedChatView({ scopeId, role, onUnavailable }: {
  scopeId: string;
  role: "viewer" | "editor" | "owner";
  onUnavailable?: () => void;
}) {
  const actorId = useConnection((state) => state.userId);
  const platformHost = useConnection((state) => state.platformHost);
  const organizationStatus = useConnection((state) => state.organizationStatus);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const api = useDesktopCollaborationApi(platformHost, organizationStatus !== "none");
  if (organizationStatus === "none") {
    return <div role="alert" className="m-auto max-w-lg rounded-xl border p-8 text-center">
      Organization sharing is no longer available for this account.
    </div>;
  }
  if (!actorId || !api) {
    return <div role="alert" className="m-auto max-w-lg rounded-xl border p-8 text-center">
      Shared Chats are unavailable. Reconnect your Matrix account and try again.
    </div>;
  }
  return <div data-slot="studio-shared-chat" className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
    <SharedChatPanel api={api} actorId={actorId} runtimeId={`desktop:${runtimeSlot}`} scopeId={scopeId} accessRole={role}
      layers={COLLABORATION_LAYERS} onUnavailable={onUnavailable} discussionPanel={false} />
  </div>;
}
