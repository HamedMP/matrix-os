import { useEffect, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { isNeedsYou } from "@matrix-os/contracts/agents-orchestration";
import { Button } from "../Button.js";
import type { AgentsInboxStore } from "./inbox-store.js";
import type { InboxOpenHandler } from "./inbox-actions.js";
import type { AgentsClient } from "./agents-client.js";
import { useActivityReview, useAgentsInbox } from "./use-agents-inbox.js";
import { runningInventory } from "./inbox-model.js";
import { SpawnPicker } from "./SpawnPicker.js";
import { RunningControls, type RunningGrouping } from "./RunningControls.js";
import { RunningTab, type RunningView } from "./RunningTab.js";
import { AgentsInfoTip } from "./AgentsInfoTip.js";
import { ActivityView } from "./ActivityView.js";
import { RacesTab } from "./RacesTab.js";
import { RaceLauncher } from "./RaceLauncher.js";
import { muted, border } from "./agent-styles.js";

type AgentsTab = "running" | "races" | "rabbits" | "activity";

/** INB-7 Agents page: header, Running · Activity tabs with counts, and "New agent" (SPN-1). */
export function AgentsPage({ store, onOpen, device, computerCount, rabbits, windowTitled, onOpenComputers }: {
  store: AgentsInboxStore;
  onOpen: InboxOpenHandler;
  device: string;
  computerCount?: number;
  windowTitled?: boolean;
  onOpenComputers?: () => void;
  rabbits?: { count: number | null; content: ReactNode };
}) {
  // Spec 2782 agents_inbox_opened: once per mount of the page.
  useEffect(() => { store.opened(); }, [store]);
  const computers = useAgentsInbox(store);
  const [spawning, setSpawning] = useState(false);
  const [racing, setRacing] = useState(false);
  const [selectedTab, setTab] = useState<AgentsTab>("activity");
  const review = useActivityReview(store);
  useEffect(() => {
    if (review) setTab("activity");
  }, [review]);
  const tab = selectedTab === "rabbits" && !rabbits ? "activity" : selectedTab;
  const [grouping, setGrouping] = useState<RunningGrouping>("Status");
  const [runningView, setRunningView] = useState<RunningView>("cards");
  const [scopeId, setScopeId] = useState<string | null>(null);
  const scope = computers.find((computer) => computer.computerId === scopeId);
  const needsCount = computers.reduce((total, computer) => total + Object.values(computer.items).filter((item) => isNeedsYou(item.kind)).length, 0);
  const { count: runningCount } = runningInventory(computers);
  const machineCount = computerCount ?? computers.length;
  const subtitle = `across ${machineCount} ${machineCount === 1 ? "computer" : "computers"}`;
  const allRead = computers.every((computer) => Object.values(computer.items).every((item) => item.readAt));
  const activeTab = tab === "races" ? "running" : tab;
  const launchComputer = (activeTab === "running" ? scope : null) ?? computers[0];
  const spawnComputer = launchComputer?.computerId ?? null;
  const spawnClient = spawnComputer ? store.clientFor(spawnComputer) : null;
  const tabs: ReadonlyArray<{ id: AgentsTab; label: string; count?: number | null; color?: string }> = [
    { id: "running", label: "Running", count: runningCount },
    ...(rabbits ? [{ id: "rabbits" as const, label: "Rabbits", count: rabbits.count }] : []),
    { id: "activity", label: "Activity", count: needsCount, color: "var(--studio-status-needs-you, currentColor)" },
  ];

  return <section aria-label="Agents" className="relative flex h-full min-h-0 flex-col" data-testid="agents-page"
    style={{ background: "var(--studio-surface-base, var(--card))", color: "var(--studio-text-primary, var(--foreground))" }}>
    <header className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2">
      {windowTitled ? null : <h1 className="text-lg font-semibold">Agents</h1>}
      <p className="text-[13px] leading-[18px]" style={{ color: "var(--studio-text-faint, var(--muted-foreground))" }}>{subtitle}</p>
      {tab === "running" ? <RunningControls computers={computers} computerId={scope?.computerId ?? null}
        grouping={grouping} onGrouping={(next) => { setGrouping(next); setRunningView("cards"); }} onComputer={setScopeId} /> : null}
      {tab === "running" && spawnClient ? <Button tone="studio" variant="ghost" size="sm" onClick={() => setTab("races")}>Races</Button> : null}
      {tab === "races" ? <AgentsInfoTip text="One task, several agents. Compare results." /> : null}
      <AgentsPageAction tab={tab} canLaunch={Boolean(spawnClient)} allRead={allRead}
        onMarkAllRead={() => { void store.markAllRead(device); }}
        onNewAgent={() => setSpawning(true)} onNewRace={() => setRacing(true)} />
    </header>
    <nav role="tablist" aria-label="Agents views" className="flex gap-4 border-b px-5" style={border}>
      {tabs.map((entry) => <button key={entry.id} type="button" role="tab" aria-selected={activeTab === entry.id} onClick={() => setTab(entry.id)}
        className="border-b-2 py-2 text-xs font-medium"
        style={{ borderColor: activeTab === entry.id ? "var(--studio-action-primary, var(--foreground))" : "transparent", ...(activeTab === entry.id ? {} : muted) }}>
        {entry.label} {entry.count != null ? <span style={entry.color ? { color: entry.color } : muted}>{entry.count}</span> : null}
      </button>)}
    </nav>
    {tab === "rabbits" ? <div className="min-h-0 flex-1 overflow-y-auto">{rabbits?.content}</div> :
      <AgentsTabBody onSpaceTree={id => { setScopeId(id); setRunningView("tree"); setTab("running"); }} onOpenComputers={onOpenComputers} tab={tab} view={runningView} onView={setRunningView} grouping={grouping} scope={scope?.computerId ?? null} store={store} onOpen={onOpen} device={device} computerId={spawnComputer} client={spawnClient}
        version={launchComputer?.cursor ?? 0} onNewAgent={spawnClient ? () => setSpawning(true) : undefined} onNewRace={() => setRacing(true)} />}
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
  if (tab === "rabbits") return null;
  if (tab === "activity") {
    return allRead ? null : <Button tone="studio" variant="ghost" size="sm" className="ml-auto"
      onClick={onMarkAllRead}>Mark all read</Button>;
  }
  if (!canLaunch) return null;
  return tab === "running"
    ? <Button tone="studio" data-testid="new-agent" onClick={onNewAgent}><Plus aria-hidden size={14} />New agent</Button>
    : <Button tone="studio" className="ml-auto" data-testid="new-race" onClick={onNewRace}>Race</Button>;
}

function AgentsTabBody({ tab, view, onView, grouping, scope, store, onOpen, device, computerId, client, version, onNewAgent, onNewRace, onOpenComputers, onSpaceTree }: {
  tab: AgentsTab;
  view: RunningView;
  onView(view: RunningView): void;
  onSpaceTree(computerId: string): void;
  grouping: RunningGrouping;
  scope: string | null;
  store: AgentsInboxStore;
  onOpen: InboxOpenHandler;
  device: string;
  computerId: string | null;
  client: AgentsClient | null;
  version: number;
  onNewAgent?: () => void;
  onOpenComputers?: () => void;
  onNewRace(): void;
}) {
  const openTab = (ref: { workspaceId: string | null; tabId: string | null }, targetComputer = computerId) => {
    if (ref.workspaceId && ref.tabId && targetComputer) onOpen({ kind: "terminal", workspaceId: ref.workspaceId, tabId: ref.tabId }, { computerId: targetComputer });
  };
  if (tab === "races" && client) {
    return <div className="min-h-0 flex-1 overflow-y-auto"><RacesTab client={client} version={version} onNewRace={onNewRace} onOpenEntry={openTab} /></div>;
  }
  if (tab === "running") {
    return <div className="min-h-0 flex-1 overflow-y-auto"><RunningTab key={JSON.stringify(scope)} display={{ view, setView: onView }} grouping={grouping} scope={scope} store={store} onOpenNode={openTab} onNewAgent={onNewAgent} /></div>;
  }
  return <ActivityView onSpaceTree={onSpaceTree} onOpenComputers={onOpenComputers} store={store} onOpen={onOpen} device={device} />;
}
