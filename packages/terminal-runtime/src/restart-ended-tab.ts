import { createHash } from "node:crypto";
import type { TerminalEndedTabRestart, TerminalRef } from "@matrix-os/contracts";
import { tabSessionName } from "./engine-routing-adapter.js";
import { TerminalRuntimeError } from "./errors.js";
import { terminalTabIncarnation } from "./incarnation.js";
import type { ZellijRuntimeAdapter } from "./runtime.js";
import type { TerminalWorkspaceStore } from "./workspace-store.js";

export function restartTerminalTabId(ref: TerminalRef, input: TerminalEndedTabRestart): string {
  const identity = JSON.stringify([ref.workspaceId, ref.tabId, input.expectedIncarnation, input.requestId]);
  return "tt_" + createHash("sha256").update("restart-terminal:").update(identity).digest("hex").slice(0, 32);
}

/** Reuse the failed tab's saved folder. Never dispatch its stored command or release its history. */
export async function endedTerminalRestartSource(
  store: TerminalWorkspaceStore,
  engine: ZellijRuntimeAdapter,
  ref: TerminalRef,
  expectedIncarnation: string,
): Promise<{ name: string; cwd: string }> {
  const workspace = await store.getRuntimeWorkspace(ref.workspaceId);
  const tab = workspace?.tabs[ref.tabId];
  if (!workspace || !tab || tab.accessScope !== "owner") throw new TerminalRuntimeError("not_found");
  if (terminalTabIncarnation(tab) !== expectedIncarnation) throw new TerminalRuntimeError("conflict");
  if (workspace.scope === "herdr" || tab.nativeHost || (tab.status !== "exited" && tab.status !== "failed")
    || !engine.findTabByInternalNameReadOnly) throw new TerminalRuntimeError("unavailable");

  const session = tabSessionName(workspace, tab);
  const found = await engine.findTabByInternalNameReadOnly(session, tab.zellijTabName,
    { tabId: tab.zellijTabId, paneId: tab.zellijPaneId });
  if (found && (found.tabId !== tab.zellijTabId || found.paneId !== tab.zellijPaneId
    || await engine.getCommandState?.(session, found.tabId, found.paneId) !== "exited")) {
    throw new TerminalRuntimeError("unavailable");
  }
  return { name: tab.name, cwd: tab.cwd };
}
