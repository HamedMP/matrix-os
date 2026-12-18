import type { TerminalRef } from "@matrix-os/contracts";
import { desktopLinkDevicePrefix } from "@matrix-os/contracts/desktop-link";
import { HERDR_SESSION_LIST_MAX } from "@matrix-os/contracts/herdr-terminals";
import {
  closeDesktopTerminal, loadDesktopMachines, loadDesktopTerminals, type DesktopLinkRequest,
} from "@matrix-os/ui/desktop-link";

export function shellDesktopLinkRequest(gatewayUrl: string): DesktopLinkRequest {
  return (path, init) => fetch(`${gatewayUrl}${path}`, {
    ...init, signal: init.signal ?? AbortSignal.timeout(10_000),
  });
}

export async function closeLinkedWebTerminal(gatewayUrl: string, ref: TerminalRef): Promise<void> {
  const prefix = desktopLinkDevicePrefix(ref.workspaceId);
  if (!prefix) throw new Error("Linked desktop unavailable");
  const request = shellDesktopLinkRequest(gatewayUrl);
  const { machines } = await loadDesktopMachines(request);
  const matches = machines.filter((machine) => machine.deviceId.startsWith(prefix));
  const [machine] = matches;
  if (matches.length !== 1 || !machine || machine.state !== "online") throw new Error("Linked desktop unavailable");

  const { workspaceId, sessions } = await loadDesktopTerminals(request, machine.deviceId);
  const terminals = sessions.filter((session) => session.tabId === ref.tabId);
  const [terminal] = terminals;
  if (workspaceId !== ref.workspaceId || terminals.length > 1) throw new Error("Linked terminal unavailable");
  if (!terminal) {
    // A capped inventory may omit an active terminal. Only a complete listing confirms absence.
    if (sessions.length === HERDR_SESSION_LIST_MAX) throw new Error("Linked terminal unavailable");
    return;
  }
  await closeDesktopTerminal(request, machine.deviceId, { id: terminal.id, tabId: ref.tabId });
}

export async function closeWebTerminalTab(gatewayUrl: string, ref: TerminalRef): Promise<void> {
  try {
    if (desktopLinkDevicePrefix(ref.workspaceId)) return;
    const response = await fetch(
      `${gatewayUrl}/api/terminal/workspaces/${encodeURIComponent(ref.workspaceId)}/tabs/${encodeURIComponent(ref.tabId)}`,
      { method: "DELETE", keepalive: true, signal: AbortSignal.timeout(10_000) },
    );
    if (!response.ok) console.warn("[terminal] Failed to destroy explicitly closed terminal tab");
  } catch (error: unknown) {
    console.warn(
      "[terminal] Failed to destroy explicitly closed terminal tab",
      error instanceof DOMException && error.name === "AbortError" ? "request timed out" : "request failed",
    );
  }
}
