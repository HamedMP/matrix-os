// Workspaces share a stable session suffix across both engines (spec 2772 E2).
import type { TerminalEngine } from "@matrix-os/contracts/terminal-engine";
import { TerminalRuntimeError } from "./errors.js";
import { isHerdrSessionName } from "./herdr-labels.js";
import type { ZellijRuntimeAdapter } from "./runtime.js";

type WorkspaceEngine = { zellijSessionName: string; engine?: TerminalEngine | undefined };

export function engineSessionName(name: string, engine: TerminalEngine): string {
  return name.replace(/^matrix-[wh]-/, engine === "herdr" ? "matrix-h-" : "matrix-w-");
}

export function storedTabEngine(workspace: WorkspaceEngine, tab: { engine?: TerminalEngine | undefined }): TerminalEngine {
  return tab.engine ?? (isHerdrSessionName(workspace.zellijSessionName) ? "herdr" : "zellij");
}

export function tabSessionName(workspace: WorkspaceEngine, tab: { engine?: TerminalEngine | undefined }): string {
  return engineSessionName(workspace.zellijSessionName, storedTabEngine(workspace, tab));
}

export function newTabSessionName(workspace: WorkspaceEngine): string {
  return workspace.engine ? engineSessionName(workspace.zellijSessionName, workspace.engine) : workspace.zellijSessionName;
}

type Adapter = ZellijRuntimeAdapter;

export function createEngineRoutingAdapter(engines: {
  zellij?: Adapter;
  herdr?: Adapter;
  /** Herdr import (spec 2772 phase 3b): an adopted workspace lives on the owner's own core. */
  herdrFor?: (sessionName: string) => Adapter | undefined;
}): ZellijRuntimeAdapter {
  const pick = (sessionName: string): Adapter => {
    const adapter = isHerdrSessionName(sessionName) ? (engines.herdrFor?.(sessionName) ?? engines.herdr) : engines.zellij;
    if (!adapter) throw new TerminalRuntimeError("unavailable");
    return adapter;
  };
  const optional = <K extends keyof Adapter>(sessionName: string, name: K): NonNullable<Adapter[K]> => {
    const adapter = pick(sessionName);
    const method = adapter[name];
    if (typeof method !== "function") throw new TerminalRuntimeError("unavailable");
    return (method as (...args: unknown[]) => unknown).bind(adapter) as NonNullable<Adapter[K]>;
  };
  return {
    ensureSession: async (session, size, options) => pick(session).ensureSession(session, size, options),
    createTab: async (session, input, options) => pick(session).createTab(session, input, options),
    openAttachment: async (session, input) => pick(session).openAttachment(session, input),
    subscribeWorkspace: async (session, input) => pick(session).subscribeWorkspace(session, input),
    findTabByInternalNameReadOnly: async (session, name, expected) => optional(session, "findTabByInternalNameReadOnly")(session, name, expected),
    // Engines without command-state tracking (herdr until A3) report it as unknown.
    getCommandState: async (session, tab, pane) => {
      const adapter = pick(session);
      return adapter.getCommandState ? adapter.getCommandState(session, tab, pane) : "unknown";
    },
    dumpPaneText: async (session, pane, full, name) => optional(session, "dumpPaneText")(session, pane, full, name),
    getCommandResult: async (session, tab, pane) => {
      const adapter = pick(session);
      return adapter.getCommandResult ? adapter.getCommandResult(session, tab, pane) : { state: "unknown" };
    },
    // herdr reports exits as events; it has no held panes to sweep.
    listHeldPaneExits: async (session) => {
      const adapter = pick(session);
      return adapter.listHeldPaneExits ? adapter.listHeldPaneExits(session) : [];
    },
    findTabByInternalName: async (session, name, options) => optional(session, "findTabByInternalName")(session, name, options),
    findTabsByInternalName: async (session, names, options) => optional(session, "findTabsByInternalName")(session, names, options),
    renameTab: async (session, tab, name) => {
      const adapter = pick(session);
      // Tab names live in the store; herdr has no tab chrome to rename.
      if (adapter.renameTab) await adapter.renameTab(session, tab, name);
    },
    closeTab: async (session, tab, name) => optional(session, "closeTab")(session, tab, name),
    // Only herdr keeps finished terminals; Zellij's ended tabs have no exit record to read.
    endedTabExit: async (session, name) => {
      const adapter = pick(session);
      return adapter.endedTabExit ? adapter.endedTabExit(session, name) : { exitCode: null };
    },
    deleteSession: async (session) => optional(session, "deleteSession")(session),
    scrollState: async (session, pane, line) => optional(session, "scrollState")(session, pane, line),
    resizeSession: async (session, size) => {
      const adapter = pick(session);
      if (adapter.resizeSession) await adapter.resizeSession(session, size);
    },
    writeToPane: async (session, pane, data, name) => optional(session, "writeToPane")(session, pane, data, name),
    paneAction: async (session, tab, pane, action, name) => optional(session, "paneAction")(session, tab, pane, action, name),
  };
}
