import { useCallback, useEffect, useId, useState, useSyncExternalStore, type ReactNode } from "react";
import { CheckCheck, ChevronDown, Plus } from "lucide-react";
import { Button } from "../Button.js";
import { Tooltip } from "../Tooltip.js";
import type { AgentsInboxStore, AgentsStatusFilter } from "./inbox-store.js";
import type { InboxOpenHandler } from "./inbox-actions.js";
import type { AgentsClient } from "./agents-client.js";
import { useActivityReview, useAgentsInbox } from "./use-agents-inbox.js";
import { countsAsNeedsYou, isPreventedWait, isWatchdogAlert, runningInventory } from "./inbox-model.js";
import { SpawnPicker } from "./SpawnPicker.js";
import type { FolderAgentTaskTarget } from "./folder-agent-task.js";
import { NewTaskDialog } from "./NewTaskDialog.js";
import { SessionHistoryDialog } from "./SessionHistoryDialog.js";
import { connectionDetail, SwarmOverview } from "./SwarmOverview.js";
import type { BlockedActions } from "./BlockedRow.js";
import { RunningSources } from "./RunningSources.js";
import { RunningControls, type RunningGrouping } from "./RunningControls.js";
import { RunningTab, type RunningDisplay, type RunningView } from "./RunningTab.js";
import { AgentsInfoTip } from "./AgentsInfoTip.js";
import { ActivityView } from "./ActivityView.js";
import { RacesTab } from "./RacesTab.js";
import { RaceLauncher } from "./RaceLauncher.js";
import { StudioPageHeader } from "../studio/shell/StudioPage.js";
import { Pill } from "../studio/primitives/Pill.js";
import { ContextMenu, Menu, type MenuSection } from "../studio/shell/Menu.js";
import "./agents-page.css";

type AgentsTab = "running" | "races" | "board" | "rabbits" | "activity";
const noCommand = () => null;

/** INB-7 Agents page: header, Running · Activity tabs with counts, and "New agent" (SPN-1). */
export function AgentsPage({ store, onOpen, device, computerCount, rabbits, board, runningMission, runningSources, windowTitled, onOpenComputers, onBack, blockedActions }: {
  store: AgentsInboxStore;
  onOpen: InboxOpenHandler;
  device: string;
  computerCount?: number;
  runningSources?: boolean;
  windowTitled?: boolean;
  onOpenComputers?: () => void;
  rabbits?: { count: number | null; content: ReactNode };
  /** Mission control's Board (Figma 90.1 Running · Board · Rabbits · Activity), supplied by hosts that run it. */
  board?: { count: number | null; content: ReactNode };
  /** Mission Fleet and heavy queue above the Running inventory (Figma 85.10). */
  runningMission?: ReactNode;
  /** Full-page presentation (Figma 3c.x / 4.3): the host returns to the app it covered. */
  onBack?: () => void;
  /** Figma 85.11: handlers for sign-in, switch account, move, wait for reset and not blocked; missing ones stay hidden. */
  blockedActions?: BlockedActions;
}) {
  // Spec 2782 agents_inbox_opened: once per mount of the page.
  useEffect(() => { store.opened(); }, [store]);
  const computers = useAgentsInbox(store);
  const [spawning, setSpawning] = useState(false);
  const [racing, setRacing] = useState(false);
  const [taskDialog, setTaskDialog] = useState<"new-task" | FolderAgentTaskTarget | null>(null);
  const folderTask = taskDialog === "new-task" ? null : taskDialog;
  const [history, setHistory] = useState(false);
  const [selectedTab, setTab] = useState<AgentsTab>(onBack ? "running" : "activity");
  const [statusFilter, setStatusFilter] = useState<AgentsStatusFilter | null>(null);
  const [scopeId, setScopeId] = useState<string | null>(null);
  const review = useActivityReview(store);
  useEffect(() => {
    if (review) { setStatusFilter(null); setScopeId(null); setTab("activity"); }
  }, [review]);
  const tab = (selectedTab === "rabbits" && !rabbits) || (selectedTab === "board" && !board) ? "activity" : selectedTab;
  const hostedActivity = Boolean(onBack && tab === "activity");
  const [grouping, setGrouping] = useState<RunningGrouping>("Status");
  const [runningView, setRunningView] = useState<RunningView>("cards");
  const [selecting, setSelecting] = useState(false);
  const command = useSyncExternalStore(store.subscribe, store.runningCommand?.current ?? noCommand, noCommand);
  useEffect(() => {
    if (!command || !onBack) return;
    const filter = command === "working" || command === "needs-you" ? command : null;
    const activity = command === "activity" || filter === "needs-you";
    setStatusFilter(filter);
    if (filter || activity) { setScopeId(null); setGrouping("Status"); }
    setTab(activity ? "activity" : "running");
    setRunningView(command === "space-tree" ? "tree" : command === "swarm-list" ? "list" : "cards");
    setSelecting(command === "send-to-several");
    if (typeof command === "object" || command === "new-task") {
      setTaskDialog(typeof command === "object" ? command.target : command);
    }
    store.runningCommand?.select(null);
  }, [command, store, onBack]);
  const loadProjects = useCallback(async (computerId: string, signal: AbortSignal) =>
    [...new Set([...(await store.workspaceProjects(computerId, signal)).values()].filter((id): id is string => id !== null))].sort(), [store]);
  const scope = computers.find((computer) => computer.computerId === scopeId);
  const needsCount = computers.reduce((total, computer) => total + Object.values(computer.items).filter((item) => countsAsNeedsYou(item.kind)).length, 0);
  const { count: runningCount, shown: runningShown } = runningInventory(computers);
  const partialCount = runningCount === null && runningShown > 0;
  const machineCount = computerCount ?? computers.length;
  const across = `across ${machineCount} ${machineCount === 1 ? "computer" : "computers"}`;
  // Figma 3c.1 and section 90 share the complete agent total. Partial inventory has no exact total.
  // Figma 85.1: "17 goals across 3 computers" on Board, once the board knows its goal count.
  const goals = tab === "board" && board?.count != null ? `${board.count} ${board.count === 1 ? "goal" : "goals"} ` : "";
  const showAgentTotal = tab === "running" || hostedActivity;
  const subtitle = showAgentTotal && runningCount !== null ? `${runningCount} ${across}` : `${goals}${across}`;
  const activityScope = hostedActivity ? scope : undefined;
  const activityComputers = activityScope ? [activityScope] : computers;
  const activityItems = tab === "activity" ? activityComputers.flatMap(computer => Object.values(computer.items)) : [];
  const watchdogActivity = hostedActivity && activityItems.some(item =>
    (statusFilter !== "needs-you" || countsAsNeedsYou(item.kind)) && (isWatchdogAlert(item) || isPreventedWait(item)));
  const activeTab = tab === "races" ? "running" : tab;
  const launchComputer = (activeTab === "running" || hostedActivity ? scope : null) ?? computers.find(computer => store.clientFor(computer.computerId));
  const spawnComputer = launchComputer?.computerId ?? null;
  const spawnClient = spawnComputer ? store.clientFor(spawnComputer) : null;
  const tabs: ReadonlyArray<{ id: AgentsTab; label: string; count?: number | null; color?: string }> = [
    { id: "running", label: "Running", count: partialCount ? runningShown : runningCount },
    ...(board ? [{ id: "board" as const, label: "Board", count: board.count }] : []),
    ...(rabbits ? [{ id: "rabbits" as const, label: "Rabbits", count: rabbits.count }] : []),
    { id: "activity", label: "Activity", count: needsCount, color: "var(--studio-status-needs-you, currentColor)" },
  ];

  function toggleRunningView(view: "tree" | "list") {
    setStatusFilter(null);
    setSelecting(false);
    setRunningView(runningView === view ? "cards" : view);
  }
  const runningMenu: MenuSection[] = tab === "running" && spawnClient ? [{ id: "views", items: [
      { id: "tree", label: runningView === "tree" ? "Cards" : "Space tree", onSelect: () => toggleRunningView("tree") },
      { id: "list", label: runningView === "list" ? "Cards" : "Swarm list", onSelect: () => toggleRunningView("list") },
      // The send bar has no close button (Figma 3c.6): this item, Escape or sending ends it.
      { id: "several", label: selecting ? "Stop sending to several" : "Send to several", disabled: runningView !== "cards", onSelect: () => setSelecting(!selecting) },
    ] }, { id: "more", items: [
      { id: "races", label: "Races", onSelect: () => { setStatusFilter(null); setTab("races"); } },
      { id: "open-new", label: "Open new…", onSelect: () => setSpawning(true) },
      { id: "history", label: "Session history…", onSelect: () => setHistory(true) },
    ] }] : [];

  const raceTip = tab === "races" ? <AgentsInfoTip text="One task, several agents. Compare results." /> : null;
  const markRead = !watchdogActivity && activityItems.some(item => !item.readAt) ? <Button tone="studio" variant="ghost" size="sm"
    onClick={() => {
      if (activityScope) void store.markAllRead(device, activityScope.computerId);
      else void store.markAllRead(device);
    }}><CheckCheck aria-hidden size={14} />Mark all read</Button> : null;
  const showAgentControls = tab === "running" || tab === "board" || hostedActivity;
  const actions = <>
    {/* The page keeps its toolbar in section 90. Grouping opens Running from another view. */}
    {showAgentControls ? <RunningControls computers={computers} computerId={scope?.computerId ?? null}
      grouping={grouping} onGrouping={(next) => { setStatusFilter(null); setGrouping(next); setRunningView("cards"); setTab("running"); }} onComputer={setScopeId} /> : null}
    {!hostedActivity && markRead}
    <AgentsPageAction tab={tab} showNewAgent={showAgentControls} canLaunch={Boolean(spawnClient)}
      onNewAgent={() => setTaskDialog("new-task")} onNewRace={() => setRacing(true)} />
  </>;

  return <section aria-label="Agents" className="agents-page ph-no-capture relative flex h-full min-h-0 flex-col" data-testid="agents-page" data-tab={activeTab}
    style={{ background: "var(--studio-surface-base, var(--card))", color: "var(--studio-text-primary, var(--foreground))" }}>
    {onBack ? <StudioPageHeader title="Agents" meta={subtitle} onBack={onBack} actions={<>{raceTip}{actions}</>} /> :
      <header className="agents-page-header">
        {windowTitled ? null : <h1>Agents</h1>}
        <p className="agents-page-subtitle">{subtitle}</p>
        {raceTip}
        <div className="agents-page-actions">{actions}</div>
      </header>}
    <div className="agents-tabs-row" data-tab={activeTab}>
      <nav role="tablist" aria-label="Agents views" className="agents-tabs" data-tab={activeTab}>
        {tabs.map(entry => {
          const partial = entry.id === "running" && partialCount;
          const hasMenu = entry.id === "running" && runningMenu.length > 0;
          const button = <button key={entry.id} type="button" role="tab" aria-selected={activeTab === entry.id} onClick={() => { setStatusFilter(null); setTab(entry.id); }}
            className="st-page-tab agents-tab-item" title={partial ? "Agents shown from available or cached results" : undefined}>
            {entry.label} {entry.count != null ? <span className="agents-tab-count" data-tone={entry.color ? "needs-you" : undefined}>
              {entry.count}{partial ? " shown" : null}</span> : null}
            {hasMenu && <ChevronDown aria-hidden size={12} />}
          </button>;
          return hasMenu ? <ContextMenu key={entry.id} label="Agent views" sections={runningMenu}>
            <span className="contents"><Menu label="Agent views" trigger={button} sections={runningMenu} /></span>
          </ContextMenu> : button;
        })}
      </nav>
      {hostedActivity && markRead && <div className="agents-tab-action">{markRead}</div>}
    </div>
    {statusFilter && <div className="flex items-center gap-2 px-7 text-xs">
      <Pill tone={statusFilter}>{statusFilter === "working" ? "Working" : "Needs you"}</Pill>
      <Button tone="studio" size="sm" variant="ghost" onClick={() => setStatusFilter(null)}>Clear filter</Button>
    </div>}
    {tab === "board" ? <div className="agents-board-body min-h-0 flex-1 overflow-y-auto" data-testid="agents-board">{board?.content}</div> :
    tab === "rabbits" ? <div className="min-h-0 flex-1 overflow-y-auto">{rabbits?.content}</div> :
      <AgentsTabBody runningMission={runningMission} runningSources={runningSources} statusFilter={statusFilter} activityScope={activityScope?.computerId} onSpaceTree={id => { setStatusFilter(null); setScopeId(id); setRunningView("tree"); setTab("running"); }} onOpenComputers={onOpenComputers} tab={tab}
        display={{ view: runningView, setView: setRunningView, selecting, setSelecting }} grouping={grouping} scope={scope?.computerId ?? null} store={store} onOpen={onOpen} device={device} computerId={spawnComputer} client={spawnClient}
        version={launchComputer?.cursor ?? 0} onNewAgent={spawnClient ? () => setTaskDialog("new-task") : undefined} onNewRace={() => setRacing(true)} blockedActions={blockedActions} />}
    {taskDialog || spawnClient ? <NewTaskDialog key={folderTask ? JSON.stringify(folderTask) : "new-task"} open={taskDialog !== null}
      onClose={() => setTaskDialog(current => current === taskDialog ? null : current)} initialComputerId={spawnComputer} folderTarget={folderTask ?? undefined} scopeSignal={store.scopeSignal}
      computers={computers.map((computer) => ({ computerId: computer.computerId, name: computer.name, client: store.clientFor(computer.computerId),
        connection: connectionDetail(computer),
        running: computer.nodesStatus === "ready" ? Object.values(computer.nodes).filter((node) => node.state === "live" || node.state === "starting").length : null }))}
      loadProjects={loadProjects}
      onStarted={(node, computerId) => {
        if (node.focus) onOpen({ kind: "terminal", workspaceId: node.workspaceId, tabId: node.tabId }, { computerId });
        setTab("running");
      }} /> : null}
    <SessionHistoryDialog open={history} onClose={() => setHistory(false)} store={store} onOpen={onOpen} />
    {spawnClient ? <RaceLauncher open={racing} onClose={() => setRacing(false)} client={spawnClient} onStarted={() => setTab("races")} /> : null}
    {spawnClient && spawnComputer ? <SpawnPicker open={spawning} onClose={() => setSpawning(false)} client={spawnClient} initialTarget="tab"
      onSpawned={(node) => {
        // A person spawning in the foreground goes there; background spawns stay out of the way (SPN-5).
        if (node.focus) onOpen({ kind: "terminal", workspaceId: node.workspaceId, tabId: node.tabId }, { computerId: spawnComputer });
      }} /> : null}
  </section>;
}

function AgentsPageAction({ tab, showNewAgent, canLaunch, onNewAgent, onNewRace }: {
  tab: AgentsTab;
  showNewAgent: boolean;
  canLaunch: boolean;
  onNewAgent(): void;
  onNewRace(): void;
}) {
  const reasonId = useId();
  if (!showNewAgent) return tab === "races" && canLaunch
    ? <Button tone="studio" data-testid="new-race" onClick={onNewRace}>Race</Button>
    : null;
  if (!canLaunch) {
    const reason = "Connect a computer to start an agent.";
    return <Tooltip tone="studio" position="left" content={<span id={reasonId}>{reason}</span>} tabIndex={0} role="group"
      aria-label="New agent" aria-describedby={reasonId}>
      <Button tone="studio" data-testid="new-agent" disabled aria-describedby={reasonId}>
        <Plus aria-hidden size={14} />New agent
      </Button>
    </Tooltip>;
  }
  return <Button tone="studio" data-testid="new-agent" onClick={onNewAgent}><Plus aria-hidden size={14} />New agent</Button>;
}

function AgentsTabBody({ tab, runningMission, runningSources, statusFilter, activityScope, display, grouping, scope, store, onOpen, device, computerId, client, version, onNewAgent, onNewRace, onOpenComputers, onSpaceTree, blockedActions }: {
  tab: AgentsTab;
  runningMission?: ReactNode;
  runningSources?: boolean;
  activityScope?: string;
  statusFilter: AgentsStatusFilter | null;
  blockedActions?: BlockedActions;
  display: RunningDisplay;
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
  if (tab === "running" && display.view === "list") {
    // Figma 5.2: every agent as one list, grouped by computer, with inline answers.
    return <div className="min-h-0 flex-1 overflow-y-auto">{runningMission}<SwarmOverview store={store} onOpen={onOpen} onNewTask={onNewAgent} /></div>;
  }
  if (tab === "running") {
    const terminals = <RunningTab key={JSON.stringify(scope)} workingOnly={statusFilter === "working"} display={display} grouping={grouping} scope={scope} store={store} onOpenNode={openTab} onNewAgent={onNewAgent} />;
    return <div className="min-h-0 flex-1 overflow-y-auto">{runningMission}{runningSources && display.view === "cards" && !display.selecting && !statusFilter
      ? <RunningSources scope={scope} store={store} onOpen={onOpen}>{terminals}</RunningSources> : terminals}</div>;
  }
  return <ActivityView computerId={activityScope} needsYouOnly={statusFilter === "needs-you"} onSpaceTree={onSpaceTree} onOpenComputers={onOpenComputers} store={store} onOpen={onOpen} device={device} blockedActions={blockedActions} />;
}
