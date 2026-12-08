import { useEffect, useState, type CSSProperties } from "react";
import { Plus } from "lucide-react";
import { isNeedsYou } from "@matrix-os/contracts/agents-orchestration";
import { Button } from "../Button.js";
import type { AgentsInboxStore } from "./inbox-store.js";
import type { InboxOpenHandler } from "./inbox-actions.js";
import type { AgentsClient } from "./agents-client.js";
import { useAgentsInbox } from "./use-agents-inbox.js";
import { SpawnPicker } from "./SpawnPicker.js";
import { RunningTab } from "./RunningTab.js";
import { ActivityView } from "./ActivityView.js";
import { RacesTab } from "./RacesTab.js";
import { RaceLauncher } from "./RaceLauncher.js";

const muted: CSSProperties = { color: "var(--studio-text-muted, var(--muted-foreground))" };
const border: CSSProperties = { borderColor: "var(--studio-border-default, var(--border))" };

type AgentsTab = "running" | "races" | "activity";

/** INB-7 Agents page: header, Running · Activity tabs with counts, and "New agent" (SPN-1). */
export function AgentsPage({ store, onOpen, device, computerCount }: {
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
  const runningCount = computers.reduce((total, computer) => total + Object.keys(computer.nodes).length, 0);
  const machineCount = computerCount ?? computers.length;
  const subtitle = `across ${machineCount} ${machineCount === 1 ? "computer" : "computers"}`;
  const allRead = computers.every((computer) => Object.values(computer.items).every((item) => item.readAt));
  const spawnComputer = computers[0]?.computerId ?? null;
  const spawnClient = spawnComputer ? store.clientFor(spawnComputer) : null;
  const tabs: ReadonlyArray<{ id: AgentsTab; label: string; count?: number; color?: string }> = [
    { id: "running", label: "Running", count: runningCount },
    { id: "races", label: "Races" },
    { id: "activity", label: "Activity", count: needsCount, color: "var(--studio-status-needs-you, currentColor)" },
  ];

  return <section aria-label="Agents" className="relative flex h-full min-h-0 flex-col" data-testid="agents-page"
    style={{ background: "var(--studio-surface-base, var(--card))", color: "var(--studio-text-primary, var(--foreground))" }}>
    <header className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2">
      <h1 className="text-lg font-semibold">Agents</h1>
      <p className="text-xs" style={muted}>{tab === "running" ? `${runningCount} ${subtitle}` : subtitle}</p>
      <AgentsPageAction tab={tab} canLaunch={Boolean(spawnClient)} allRead={allRead}
        onMarkAllRead={() => { void store.markAllRead(device); }}
        onNewAgent={() => setSpawning(true)} onNewRace={() => setRacing(true)} />
    </header>
    <nav role="tablist" aria-label="Agents views" className="flex gap-4 border-b px-5" style={border}>
      {tabs.map((entry) => <button key={entry.id} type="button" role="tab" aria-selected={tab === entry.id} onClick={() => setTab(entry.id)}
        className="border-b-2 py-2 text-xs font-medium"
        style={{ borderColor: tab === entry.id ? "var(--studio-action-primary, var(--foreground))" : "transparent", ...(tab === entry.id ? {} : muted) }}>
        {entry.label} {entry.count !== undefined ? <span style={entry.color ? { color: entry.color } : muted}>{entry.count}</span> : null}
      </button>)}
    </nav>
    <AgentsTabBody tab={tab} store={store} onOpen={onOpen} device={device} computerId={spawnComputer} client={spawnClient}
      version={computers[0]?.cursor ?? 0} onNewRace={() => setRacing(true)} />
    {spawnClient ? <RaceLauncher open={racing} onClose={() => setRacing(false)} client={spawnClient} onStarted={() => setTab("races")} /> : null}
    {spawnClient && spawnComputer ? <SpawnPicker open={spawning} onClose={() => setSpawning(false)} client={spawnClient} initialTarget="tab"
      onSpawned={(node) => {
        // A person spawning in the foreground goes there; background spawns stay out of the way (SPN-5).
        if (node.focus) onOpen({ kind: "terminal", workspaceId: node.workspaceId, tabId: node.tabId }, { computerId: spawnComputer });
      }} /> : null}
  </section>;
}

function AgentsPageAction({ tab, canLaunch, allRead, onMarkAllRead, onNewAgent, onNewRace }: {
  tab: AgentsTab;
  canLaunch: boolean;
  allRead: boolean;
  onMarkAllRead(): void;
  onNewAgent(): void;
  onNewRace(): void;
}) {
  if (tab === "activity") {
    return allRead ? null : <Button tone="studio" variant="ghost" size="sm" className="ml-auto"
      onClick={onMarkAllRead}>Mark all read</Button>;
  }
  if (!canLaunch) return null;
  return tab === "running"
    ? <Button tone="studio" className="ml-auto" data-testid="new-agent" onClick={onNewAgent}><Plus aria-hidden size={14} />New agent</Button>
    : <Button tone="studio" className="ml-auto" data-testid="new-race" onClick={onNewRace}>Race</Button>;
}

function AgentsTabBody({ tab, store, onOpen, device, computerId, client, version, onNewRace }: {
  tab: AgentsTab;
  store: AgentsInboxStore;
  onOpen: InboxOpenHandler;
  device: string;
  computerId: string | null;
  client: AgentsClient | null;
  version: number;
  onNewRace(): void;
}) {
  const openTab = (ref: { workspaceId: string | null; tabId: string | null }, targetComputer = computerId) => {
    if (ref.workspaceId && ref.tabId && targetComputer) onOpen({ kind: "terminal", workspaceId: ref.workspaceId, tabId: ref.tabId }, { computerId: targetComputer });
  };
  if (tab === "races" && client) {
    return <div className="min-h-0 flex-1 overflow-y-auto"><RacesTab client={client} version={version} onNewRace={onNewRace} onOpenEntry={openTab} /></div>;
  }
  if (tab === "running") {
    return <div className="min-h-0 flex-1 overflow-y-auto"><RunningTab store={store} onOpenNode={openTab} /></div>;
  }
  return <ActivityView store={store} onOpen={onOpen} device={device} />;
}
