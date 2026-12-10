// Every terminal on this computer with its address `<space>/<n>` (spec 2772 S1, C1).
// The client prefixes `<computer>:`; this runtime never names other computers.
import { basename } from "node:path";
import {
  TERMINAL_DIRECTORY_MAX_ENTRIES,
  TerminalDirectoryEntrySchema,
  type TerminalDirectoryEntry,
  type TerminalDirectoryStatus,
} from "@matrix-os/contracts/terminal-search";
import type { TerminalAgentStatusEntry } from "./agent-status.js";
import { terminalTabIncarnation } from "./incarnation.js";
import { MAIN_ADDRESS_SPACE, type TerminalRuntimeWorkspaceState } from "./workspace-store.js";

export { TERMINAL_DIRECTORY_MAX_ENTRIES };

interface DirectoryStore {
  assignAddressNumbers(): Promise<void>;
  assignAddressSpaces(names: ReadonlyMap<string, string>): Promise<void>;
  listRuntimeWorkspaces(): Promise<TerminalRuntimeWorkspaceState[]>;
}

export interface TerminalDirectoryOptions {
  store: DirectoryStore;
  agentStatus?: { list(): Promise<TerminalAgentStatusEntry[]> };
  /** The project's folder (absolute), for the space name; undefined uses the project id. */
  projectFolder?(projectId: string): Promise<string | undefined>;
}

export interface IncarnatedDirectoryEntry { entry: TerminalDirectoryEntry; incarnation: string }

function tabStatus(status: string): TerminalDirectoryStatus {
  return status === "exited" || status === "failed" ? "exited" : "running";
}

export function createTerminalDirectory(options: TerminalDirectoryOptions) {
  /** The folder name; the project id when it has none; null when the lookup failed (try again later). */
  async function spaceName(projectId: string): Promise<string | null> {
    try {
      const folder = await options.projectFolder?.(projectId);
      return folder ? basename(folder) : projectId;
    } catch (error: unknown) {
      console.warn("[terminal-runtime] project folder unavailable", error instanceof Error ? error.name : "unknown_error");
      return null;
    }
  }

  /**
   * Gives new project workspaces their space once; it never changes after (spec 2772 S1).
   * A workspace whose folder could not be read waits for a later listing, unlisted.
   */
  async function workspacesWithSpaces(): Promise<TerminalRuntimeWorkspaceState[]> {
    const workspaces = await options.store.listRuntimeWorkspaces();
    const names = new Map<string, string>();
    for (const workspace of workspaces) {
      if (workspace.scope !== "project" || workspace.addressSpace) continue;
      const name = await spaceName(workspace.projectId);
      if (name !== null) names.set(workspace.id, name);
    }
    if (names.size === 0) return workspaces;
    await options.store.assignAddressSpaces(names);
    return options.store.listRuntimeWorkspaces();
  }

  const directory = {
    /** Each terminal with its tab incarnation, which tells it from an earlier tab with the same ids. */
    async listIncarnated(): Promise<IncarnatedDirectoryEntry[]> {
      await options.store.assignAddressNumbers();
      const workspaces = await workspacesWithSpaces();
      let statuses = new Map<string, TerminalAgentStatusEntry>();
      try {
        statuses = new Map((await options.agentStatus?.list() ?? []).map((entry) => [`${entry.ref.workspaceId}:${entry.ref.tabId}`, entry]));
      } catch (error: unknown) {
        // Status is advisory: the directory still lists every terminal.
        console.warn("[terminal-runtime] directory status unavailable", error instanceof Error ? error.name : "unknown_error");
      }
      const entries: IncarnatedDirectoryEntry[] = [];
      for (const workspace of workspaces) {
        const space = workspace.scope === "main" ? MAIN_ADDRESS_SPACE : workspace.addressSpace;
        if (space === undefined) continue;
        const tabs = Object.values(workspace.tabs).sort((left, right) => left.order - right.order);
        for (const tab of tabs) {
          if (entries.length >= TERMINAL_DIRECTORY_MAX_ENTRIES) return entries;
          if (tab.addressNumber === undefined) continue;
          // Links attach without Chat context, and Chat-scoped tabs refuse that (spec 2772 S3).
          if (tab.accessScope === "chat") continue;
          const reported = statuses.get(`${workspace.id}:${tab.id}`);
          const ended = tab.status === "exited" || tab.status === "failed";
          const entry = TerminalDirectoryEntrySchema.safeParse({
            ref: { workspaceId: workspace.id, tabId: tab.id },
            name: tab.name,
            space,
            number: tab.addressNumber,
            localAddress: `${space}/${tab.addressNumber}`,
            status: !ended && reported ? reported.status : tabStatus(tab.status),
            statusAt: new Date(!ended && reported?.reportedAt ? reported.reportedAt : tab.updatedAt).toISOString(),
            cwd: tab.cwd,
            ...(tab.agent ? { agent: tab.agent.providerId } : {}),
            updatedAt: new Date(tab.updatedAt).toISOString(),
          });
          if (entry.success) entries.push({ entry: entry.data, incarnation: terminalTabIncarnation(tab) });
        }
      }
      return entries;
    },
    async list(): Promise<TerminalDirectoryEntry[]> {
      return (await directory.listIncarnated()).map((listed) => listed.entry);
    },
  };
  return directory;
}

export type TerminalDirectory = ReturnType<typeof createTerminalDirectory>;
