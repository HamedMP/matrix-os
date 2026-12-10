import { createStudioComputersStore, type StudioComputersSource } from "@matrix-os/ui/studio";
import type { StudioComputerSummary, StudioSessionLite } from "@matrix-os/contracts/studio";
import { createApiClient, type ApiClient } from "../../lib/api";
import { listComputerTabs } from "../../features/terminal-window/computer-terminals";
import { useConnection } from "../connection";
import { useRuntimeComputers } from "../runtime-computers";

// swarm-stub: @matrix-os/client `client.computers.list()` / `client.computer(slot)` from WS-2. Until it
// lands, Electron reads today's computer list and each computer's terminal tabs through its own
// gateway (the Terminal window's per-computer API, credentials held by main), and derives the counts.
const revisions = new Map<string, number>();

function summaryFromTabs(slot: string, tabs: Awaited<ReturnType<typeof listComputerTabs>>, version: string): StudioComputerSummary {
  const revision = (revisions.get(slot) ?? 0) + 1;
  if (revisions.size >= 85 && !revisions.has(slot)) revisions.clear();
  revisions.set(slot, revision);
  const live = tabs.filter((tab) => !tab.ended);
  return {
    revision,
    generatedAt: new Date().toISOString(),
    // Tab status says whether the shell runs, not whether an agent works: running shells count as total only.
    terminals: { total: Math.min(10_000, live.length), working: 0, needsYou: 0, failed: 0 },
    chats: { working: 0, needsYou: 0 },
    ports: 0,
    version: version.replace(/[^0-9A-Za-z.+_-]/g, "").slice(0, 64),
  };
}

function sessionsFromTabs(tabs: Awaited<ReturnType<typeof listComputerTabs>>): StudioSessionLite[] {
  return tabs.slice(0, 500).map((tab) => ({
    id: tab.refKey.slice(0, 128), title: tab.name.slice(0, 256), kind: "terminal", status: tab.ended ? "done" : "idle", group: tab.group.slice(0, 128),
  }));
}

function platformClient(): ApiClient | null {
  const host = useConnection.getState().platformHost;
  return host ? createApiClient({ baseUrl: host, getRuntimeSlot: () => "primary" }) : null;
}

export function createDesktopComputersSource(): StudioComputersSource {
  return {
    async list() {
      await useRuntimeComputers.getState().refresh();
      return useRuntimeComputers.getState().computers.map((computer) => ({
        runtimeSlot: computer.runtimeSlot, label: computer.label, kind: computer.kind, availability: computer.availability, versionLabel: computer.versionLabel,
      }));
    },
    clientFor(slot) {
      const tabs = () => {
        const api = platformClient()?.forRuntime(slot);
        if (!api) return Promise.reject(new Error("signed out"));
        return listComputerTabs(api);
      };
      let pending: ReturnType<typeof tabs> | null = null;
      const once = () => (pending ??= tabs().finally(() => { pending = null; }));
      return {
        async summary() {
          const version = useRuntimeComputers.getState().computers.find((c) => c.runtimeSlot === slot)?.versionLabel ?? "";
          return summaryFromTabs(slot, await once(), version);
        },
        async sessions() {
          return sessionsFromTabs(await once());
        },
      };
    },
  };
}

/** Electron's one computers store (R15). */
export const desktopComputersStore = createStudioComputersStore({ source: createDesktopComputersSource() });
