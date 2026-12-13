import type { ApiClient } from "../../lib/api";
import type { TerminalRef } from "@matrix-os/contracts";
import type { StudioComputerId } from "@matrix-os/contracts/studio";
import { useConnection } from "../../stores/connection";
import { useShellSessions } from "../../stores/shell-sessions";
import { useTabs, type StudioTerminalBirth } from "../../stores/tabs";
import type { ExactPaneAttachment } from "../terminal/terminal-runtime";
import { activateStudioTab } from "./studio-actions";
import { captureStudioRuntime } from "./studio-terminal-launch";

function exactCatalogEntry(authority: string, name: string, incarnation: string) {
  const { sessions, catalogAuthority } = useShellSessions.getState();
  return catalogAuthority === authority && sessions.some((session) => session.name === name
    && session.incarnation === incarnation && session.status === "active");
}

export function desktopHostedAuthority({ status, api, userId, platformHost, runtimeSlot, authGeneration }: ReturnType<typeof useConnection.getState>) {
  return status === "signed-in" && api && userId && platformHost && runtimeSlot
    ? JSON.stringify([userId, platformHost, runtimeSlot, authGeneration]) : null;
}

export type VerifyExactTerminal = (name: string, incarnation: string) => boolean;

export function openExactStudioTerminal({ title, computerId, ref, birth, verify }: {
  title: string; computerId: StudioComputerId; ref: TerminalRef; birth: StudioTerminalBirth; verify?: VerifyExactTerminal;
}): void {
  const sessionName = `${ref.workspaceId}:${ref.tabId}`;
  if (!bindExactStudioTerminal(computerId, sessionName, birth, verify)?.current()) return;
  const id = useTabs.getState().openTab({
    kind: "terminal", title, sessionName, studioTerminalBirth: birth,
    studioRef: { kind: "terminal", computerId, terminal: ref },
  });
  activateStudioTab(id);
}

export function bindExactStudioTerminal(computerId: string, name: string, birth: StudioTerminalBirth,
  verify?: VerifyExactTerminal): ExactPaneAttachment | null {
  const connection = useConnection.getState();
  const binding = captureStudioRuntime(computerId);
  if (!binding || !connection.runtimeSlot || !connection.platformHost || desktopHostedAuthority(connection) !== birth.authority) return null;
  if (birth.source === "hosted-herdr" && !verify) return null;
  const current = () => binding.current() && (verify ? verify(name, birth.incarnation) : exactCatalogEntry(birth.authority, name, birth.incarnation));
  return { baseUrl: connection.platformHost, runtimeSlot: connection.runtimeSlot, expectedIncarnation: birth.incarnation, current };
}

/** The background catalog must use the same owner stamp as the visible Studio read. */
export function bindDesktopShellCatalog(api: ApiClient) {
  const connection = useConnection.getState();
  const authority = connection.api === api ? desktopHostedAuthority(connection) : null;
  const binding = authority ? captureStudioRuntime(`computer:${connection.runtimeSlot}`) : null;
  return binding?.current() ? { api: binding.client, authority: authority ?? undefined } : { api };
}
