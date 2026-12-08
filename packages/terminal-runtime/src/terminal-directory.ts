// Every terminal on this computer with its address `<space>/<n>` (spec 2772 S1, C1).
// The client prefixes `<computer>:`; this runtime never names other computers.
import { basename } from "node:path";
import {
  TerminalDirectoryEntrySchema,
  terminalSpaceSlug,
  type TerminalDirectoryEntry,
  type TerminalDirectoryStatus,
} from "@matrix-os/contracts/terminal-search";
import type { TerminalAgentStatusEntry } from "./agent-status.js";
import type { TerminalRuntimeWorkspaceState } from "./workspace-store.js";

export const TERMINAL_DIRECTORY_MAX_ENTRIES = 10_000;
const MAIN_SPACE = "main";

interface DirectoryStore {
  assignAddressNumbers(): Promise<void>;
  listRuntimeWorkspaces(): Promise<TerminalRuntimeWorkspaceState[]>;
}

export interface TerminalDirectoryOptions {
  store: DirectoryStore;
  agentStatus?: { list(): Promise<TerminalAgentStatusEntry[]> };
  /** The project's folder (absolute), for the space name; undefined uses the project id. */
  projectFolder?(projectId: string): Promise<string | undefined>;
}

function tabStatus(status: string): TerminalDirectoryStatus {
  return status === "exited" || status === "failed" ? "exited" : "running";
}

export function createTerminalDirectory(options: TerminalDirectoryOptions) {
  async function spaceFor(workspace: TerminalRuntimeWorkspaceState, taken: Map<string, string>): Promise<string> {
    if (workspace.scope === "main") return MAIN_SPACE;
    const folder = await options.projectFolder?.(workspace.projectId).catch((error: unknown) => {
      console.warn("[terminal-runtime] project folder unavailable", error instanceof Error ? error.name : "unknown_error");
      return undefined;
    });
    let slug = terminalSpaceSlug(folder ? basename(folder) : workspace.projectId);
    if (slug === MAIN_SPACE) slug = `${MAIN_SPACE}-project`;
    // Two projects with the same folder name keep distinct spaces, decided by creation order.
    const owner = taken.get(slug);
    if (owner && owner !== workspace.id) slug = terminalSpaceSlug(`${slug.slice(0, 56)}-${workspace.id.slice(-6)}`);
    taken.set(slug, workspace.id);
    return slug;
  }

  return {
    async list(): Promise<TerminalDirectoryEntry[]> {
      await options.store.assignAddressNumbers();
      const workspaces = await options.store.listRuntimeWorkspaces();
      let statuses = new Map<string, TerminalAgentStatusEntry>();
      try {
        statuses = new Map((await options.agentStatus?.list() ?? []).map((entry) => [`${entry.ref.workspaceId}:${entry.ref.tabId}`, entry]));
      } catch (error: unknown) {
        // Status is advisory: the directory still lists every terminal.
        console.warn("[terminal-runtime] directory status unavailable", error instanceof Error ? error.name : "unknown_error");
      }
      const taken = new Map<string, string>();
      const entries: TerminalDirectoryEntry[] = [];
      for (const workspace of workspaces) {
        const space = await spaceFor(workspace, taken);
        const tabs = Object.values(workspace.tabs).sort((left, right) => left.order - right.order);
        for (const tab of tabs) {
          if (entries.length >= TERMINAL_DIRECTORY_MAX_ENTRIES) return entries;
          if (tab.addressNumber === undefined) continue;
          const reported = statuses.get(`${workspace.id}:${tab.id}`);
          const ended = tab.status === "exited" || tab.status === "failed";
          const entry = TerminalDirectoryEntrySchema.safeParse({
            ref: { workspaceId: workspace.id, tabId: tab.id },
            name: tab.name,
            space,
            number: tab.addressNumber,
            localAddress: `${space}/${tab.addressNumber}`,
            status: !ended && reported ? reported.status : tabStatus(tab.status),
            statusAt: new Date(!ended && reported ? reported.reportedAt : tab.updatedAt).toISOString(),
            cwd: tab.cwd,
            ...(tab.agent ? { agent: tab.agent.providerId } : {}),
            updatedAt: new Date(tab.updatedAt).toISOString(),
          });
          if (entry.success) entries.push(entry.data);
        }
      }
      return entries;
    },
  };
}

export type TerminalDirectory = ReturnType<typeof createTerminalDirectory>;
