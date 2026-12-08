import { useState, type CSSProperties } from "react";
import { isNeedsYou } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsInboxStore } from "./inbox-store.js";
import type { InboxOpenHandler } from "./inbox-actions.js";
import { useAgentsInbox } from "./use-agents-inbox.js";
import { SpawnPicker } from "./SpawnPicker.js";
import { RunningTab } from "./RunningTab.js";
import { ActivityView } from "./ActivityView.js";

const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };
const border: CSSProperties = { borderColor: "var(--border-subtle, var(--border))" };

type AgentsTab = "running" | "activity";

/** INB-7 Agents page: header, Running · Activity tabs with counts, and "New agent" (SPN-1). */
export function AgentsPage({ store, onOpen, device, computerCount = 1 }: {
  store: AgentsInboxStore;
  onOpen: InboxOpenHandler;
  device: string;
  computerCount?: number;
}) {
  const computers = useAgentsInbox(store);
  const [spawning, setSpawning] = useState(false);
  const [tab, setTab] = useState<AgentsTab>("activity");
  const needsCount = computers.reduce((total, computer) => total + Object.values(computer.items).filter((item) => isNeedsYou(item.kind)).length, 0);
  const runningCount = computers.reduce((total, computer) => total + Object.values(computer.nodes).filter((node) => node.state === "live" || node.state === "starting").length, 0);
  const allRead = computers.every((computer) => Object.values(computer.items).every((item) => item.readAt));
  const spawnComputer = computers[0]?.computerId ?? null;
  const spawnClient = spawnComputer ? store.clientFor(spawnComputer) : null;
  const tabs: ReadonlyArray<{ id: AgentsTab; label: string; count: number; color?: string }> = [
    { id: "running", label: "Running", count: runningCount },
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
    </header>
    <nav role="tablist" aria-label="Agents views" className="flex gap-4 border-b px-5" style={border}>
      {tabs.map((entry) => <button key={entry.id} type="button" role="tab" aria-selected={tab === entry.id} onClick={() => setTab(entry.id)}
        className="border-b-2 py-2 text-xs font-medium"
        style={{ borderColor: tab === entry.id ? "var(--text-primary, var(--foreground))" : "transparent", ...(tab === entry.id ? {} : muted) }}>
        {entry.label} {entry.count > 0 ? <span style={entry.color ? { color: entry.color } : muted}>{entry.count}</span> : null}
      </button>)}
    </nav>
    {tab === "running"
      ? <div className="min-h-0 flex-1 overflow-y-auto"><RunningTab store={store}
        onOpenNode={(node, computerId) => onOpen({ kind: "terminal", workspaceId: node.workspaceId, tabId: node.tabId }, { computerId })}
        onNewAgent={spawnClient ? () => setSpawning(true) : undefined} /></div>
      : <ActivityView store={store} onOpen={onOpen} device={device} />}
    {spawnClient && spawnComputer ? <SpawnPicker open={spawning} onClose={() => setSpawning(false)} client={spawnClient} initialTarget="tab"
      onSpawned={(node) => {
        // A person spawning in the foreground goes there; background spawns stay out of the way (SPN-5).
        if (node.focus) onOpen({ kind: "terminal", workspaceId: node.workspaceId, tabId: node.tabId }, { computerId: spawnComputer });
      }} /> : null}
  </section>;
}
