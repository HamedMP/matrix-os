import { ChatCollaboration, StudioTeamTerminal, type StudioTeamTerminalTarget } from "@matrix-os/ui";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { useConnection } from "../../stores/connection";
import { useTerminalAppearance } from "../../stores/terminal-appearance";
import { buildTerminalFontStack } from "../../lib/terminal/terminal-fonts";
import { useDesktopCollaborationApi } from "../collaboration/DesktopCollaborationOrganization";
import { getDesktopTerminalXtermTheme } from "./terminal-appearance";
import "@xterm/xterm/css/xterm.css";

const COLLABORATION_LAYERS = {
  dialog: DESKTOP_Z_INDEX.dialog,
  popover: DESKTOP_Z_INDEX.popover,
};

async function createViewport() {
  const { Terminal } = await import("@xterm/xterm");
  return new Terminal({ disableStdin: true });
}

export function DesktopSharedTerminal({ scopeId, team, onIncarnation }: {
  scopeId: string;
  team?: StudioTeamTerminalTarget;
  onIncarnation?(incarnation: string): void;
}) {
  const actorId = useConnection((state) => state.userId);
  const platformHost = useConnection((state) => state.platformHost);
  const organizationId = useConnection((state) => state.organizationId);
  const api = useDesktopCollaborationApi(platformHost, Boolean(actorId), JSON.stringify([platformHost, actorId, organizationId]));
  const terminalThemeId = useTerminalAppearance((state) => state.themeId);
  if (!actorId || !platformHost) return <div role="alert" className="m-auto max-w-lg rounded-xl border p-8 text-center">
    Shared terminal is unavailable. Reconnect your Matrix account and try again.
  </div>;
  if (team && (team.scopeId !== scopeId || (organizationId && team.organizationId !== organizationId))) {
    return <p role="alert" className="p-8">Shared terminal unavailable.</p>;
  }
  if (!api) return <p role="status" className="p-8">Loading shared terminal…</p>;
  return <div data-slot="native-shared-terminal" className="flex min-h-0 flex-1 overflow-hidden bg-[#101218]">
    {team
      ? <StudioTeamTerminal client={api.direct} target={team} actorId={actorId}
        createViewport={createViewport} onIncarnation={onIncarnation} appearance={{ theme: getDesktopTerminalXtermTheme(terminalThemeId),
          fontSize: 13, fontFamily: buildTerminalFontStack("JetBrains Mono", undefined) }} />
      : <ChatCollaboration view={{ kind: "terminal", scopeId }} api={api} actorId={actorId}
        layers={COLLABORATION_LAYERS} />}
  </div>;
}
