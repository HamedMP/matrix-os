import { useEffect, useState, type CSSProperties } from "react";
import { isNeedsYou } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsInboxStore } from "./inbox-store.js";
import type { InboxOpenHandler } from "./inbox-actions.js";
import type { AgentsClient } from "./agents-client.js";
import { useAgentsInbox } from "./use-agents-inbox.js";
import { SpawnPicker } from "./SpawnPicker.js";
import { RunningTab } from "./RunningTab.js";
import { ActivityView } from "./ActivityView.js";
import { RacesTab } from "./RacesTab.js";
import { RaceLauncher } from "./RaceLauncher.js";

const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };
const border: CSSProperties = { borderColor: "var(--border-subtle, var(--border))" };

type AgentsTab = "running" | "races" | "activity";

/** INB-7 Agents page: header, Running · Activity tabs with counts, and "New agent" (SPN-1). */
export function AgentsPage({ store, onOpen, device, computerCount = 1 }: {
  store: AgentsInboxStore;
  onOpen: InboxOpenHandler;
  device: string;
  computerCount?: number;
}) {
  // Spec 2782 agents_inbox_opened: once per mount of the page.
  useEffect(() => { store.opened(); }, [store]);
  const computers = useAgentsInbox(store);
  const [spawning, setSpawning] = useState(false);
  const [racing, setRacing] = useState(false);
  const [tab, setTab] = useState<AgentsTab>("activity");
  const needsCount = computers.reduce((total, computer) => total + Object.values(computer.items).filter((item) => isNeedsYou(item.kind)).length, 0);
  const runningCount = computers.reduce((total, computer) => total + Object.values(computer.nodes).filter((node) => node.state === "live" || node.state === "starting").length, 0);
  const allRead = computers.every((computer) => Object.values(computer.items).every((item) => item.readAt));
  const spawnComputer = computers[0]?.computerId ?? null;
  const spawnClient = spawnComputer ? store.clientFor(spawnComputer) : null;
  const tabs: ReadonlyArray<{ id: AgentsTab; label: string; count: number; color?: string }> = [
    { id: "running", label: "Running", count: runningCount },
    { id: "races", label: "Races", count: 0 },
    { id: "activity", label: "Activity", count: needsCount, color: "#EA580C" },
  ];

  return <section aria-label="Agents" className="relative flex h-full min-h-0 flex-col" data-testid="agents-page">
    <header className="flex items-baseline gap-3 px-5 pt-4">
      <h1 className="text-lg font-semibold">Agents</h1>
      <p className="text-xs" style={muted}>{computerCount > 1 ? `across ${computerCount} computers` : "on this computer"}</p>
      <button type="button" className="ml-auto text-xs font-medium" disabled={allRead} onClick={() => { void store.markAllRead(device); }}>Mark all read</button>
      {spawnClient ? <button type="button" className="rounded-md px-2.5 py-1 text-xs font-medium" data-testid="new-agent"
        style={{ background: "var(--text-primary, var(--foreground))", color: "var(--bg-surface, var(--background))" }}
        onClick={() => setSpawning(true)}>New agent</button> : null}
      {spawnClient ? <button type="button" className="rounded-md border px-2.5 py-1 text-xs font-medium" style={border} data-testid="new-race"
        onClick={() => setRacing(true)}>Race</button> : null}
    </header>
    <nav role="tablist" aria-label="Agents views" className="flex gap-4 border-b px-5" style={border}>
      {tabs.map((entry) => <button key={entry.id} type="button" role="tab" aria-selected={tab === entry.id} onClick={() => setTab(entry.id)}
        className="border-b-2 py-2 text-xs font-medium"
        style={{ borderColor: tab === entry.id ? "var(--text-primary, var(--foreground))" : "transparent", ...(tab === entry.id ? {} : muted) }}>
        {entry.label} {entry.count > 0 ? <span style={entry.color ? { color: entry.color } : muted}>{entry.count}</span> : null}
      </button>)}
    </nav>
    <AgentsTabBody tab={tab} store={store} onOpen={onOpen} device={device} computerId={spawnComputer} client={spawnClient}
      version={computers[0]?.cursor ?? 0} onNewAgent={() => setSpawning(true)} onNewRace={() => setRacing(true)} />
    {spawnClient ? <RaceLauncher open={racing} onClose={() => setRacing(false)} client={spawnClient} onStarted={() => setTab("races")} /> : null}
    {spawnClient && spawnComputer ? <SpawnPicker open={spawning} onClose={() => setSpawning(false)} client={spawnClient} initialTarget="tab"
      onSpawned={(node) => {
        // A person spawning in the foreground goes there; background spawns stay out of the way (SPN-5).
        if (node.focus) onOpen({ kind: "terminal", workspaceId: node.workspaceId, tabId: node.tabId }, { computerId: spawnComputer });
      }} /> : null}
  </section>;
}

function AgentsTabBody({ tab, store, onOpen, device, computerId, client, version, onNewAgent, onNewRace }: {
  tab: AgentsTab;
  store: AgentsInboxStore;
  onOpen: InboxOpenHandler;
  device: string;
  computerId: string | null;
  client: AgentsClient | null;
  version: number;
  onNewAgent(): void;
  onNewRace(): void;
}) {
  const openTab = (ref: { workspaceId: string | null; tabId: string | null }) => {
    if (ref.workspaceId && ref.tabId && computerId) onOpen({ kind: "terminal", workspaceId: ref.workspaceId, tabId: ref.tabId }, { computerId });
  };
  if (tab === "races" && client) {
    return <div className="min-h-0 flex-1 overflow-y-auto"><RacesTab client={client} version={version} onNewRace={onNewRace} onOpenEntry={openTab} /></div>;
  }
  if (tab === "running") {
    return <div className="min-h-0 flex-1 overflow-y-auto"><RunningTab store={store} onOpenNode={(node) => openTab(node)}
      onNewAgent={client ? onNewAgent : undefined} /></div>;
  }
  return <ActivityView store={store} onOpen={onOpen} device={device} />;
}
