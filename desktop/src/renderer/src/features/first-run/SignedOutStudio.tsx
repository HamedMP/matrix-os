import { useEffect, useId, useMemo, useRef, useState } from "react";
import { localTerminalNoticeText } from "../terminal-window/local-terminal-notices";
import { Plus, Terminal, X } from "lucide-react";
import { Button } from "@matrix-os/ui";
import { defaultSpaceColor, TerminalTabBar } from "@matrix-os/ui/terminal-pane-layout";
import { leaves } from "@matrix-os/ui/terminal-pane-tree";
import { HerdrAgentMark } from "@matrix-os/ui/terminal/herdr-agent-mark";
import type { TerminalSidebarRow } from "@matrix-os/ui/terminal-status-sidebar";
import {
  createSessionUiConfigSource, useUiConfig, ContextMenu, EmptyState, FirstAgentPrompt, SetupChecklist, fleetHealth, FleetStatus, RailButton,
  ShellLayout, sidebarTerminalKey, StatusBar, STUDIO_KIND_ICONS, STUDIO_RAIL_ICONS, StudioProjectPageContext, StudioProjectPageSurface, studioProjectPageRef, StudioSidebar, TabBar, Titlebar, type SidebarScope, type TabView,
  StudioFolderBrowserDialog, StudioPalette, useStudioActiveViewMarker, useStudioCommandItems, useStudioRootAttributes, withNativeFolders, type FirstAgentOption, type SidebarRow,
} from "@matrix-os/ui/studio";
import { buildStudioSidebarV1, STUDIO_SIDEBAR_ALL, studioSidebarV1ScopeKey, type StudioSidebarV1Scope } from "@matrix-os/ui/studio/model";
import { sidebarScopeComputer, writeDesktopSidebarScopePin } from "../studio/desktop-studio-sidebar-v1";
import { isNativeProjectComputer, useNativeStudioProjects, withAcceptedNativeProjects } from "../studio/use-native-studio-projects";
import { projectFocusedPane, useDesktopOpenFolderCommand, useNativeProjectIngress } from "../studio/use-native-project-ingress";
import { type DesktopProjectOpen, useDesktopProjectCheckoutOccurrences } from "../studio/desktop-project-checkout-occurrences";
import { useStudioDeviceId } from "../studio/use-studio-device-id";
import { invoke, onEvent } from "../../lib/operator";
import { localSessionName, useLocalTerminals } from "../terminal-window/use-local-terminals";
import type { SshMachinesState } from "../terminal-window/use-ssh-machines";
import { useStudioShell } from "../../stores/studio/studio-shell";
import { useStudioPaneTrees } from "../../stores/studio/studio-pane-trees";
import { EndTerminalConfirm } from "../studio/EndTerminalDialog";
import { useSignedOutTerminalClose } from "./use-signed-out-terminal-close";
import { isStudioHerdrPane, useSignedOutHerdrPanes, withDiscoveredHerdrPanes } from "./use-signed-out-herdr-panes";
import { StudioTerminalPanes } from "../studio/StudioTerminalPanes";
import { StudioPaneActionsContext, StudioPaneDescribeContext, type StudioPaneDescription } from "../studio/studio-pane-context";
import { terminalPresence } from "../studio/terminal-presence";
import { desktopTrafficLights, useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";
import { useDesktopStudioMaterial } from "../window/use-native-window-appearance";
import { useFirstRun } from "./first-run-store";
import type { useSignedOutTerminalTabs } from "./use-signed-out-terminal-tabs";
import { useFirstTerminalLook } from "./use-first-terminal-look";
import { FirstTerminalLookStep } from "./FirstTerminalLookStep";
import { localStudioComputers, localStudioSidebarComputers, nativeTerminalDisplayName } from "./local-studio-model";
import { LOCAL_TERMINAL_SESSION_PREFIX, type LocalMachine, type LocalTerminalAgent, type LocalTerminalFact } from "../../../../shared/local-terminals";
import type { StudioHerdrPaneRef } from "../../../../shared/studio-herdr-discovery";

const NO_FACTS: readonly LocalTerminalFact[] = [];
const NO_MACHINES: readonly LocalMachine[] = [];
const FIRST_AGENTS: ReadonlyArray<{ id: LocalTerminalAgent; label: string }> = [
  { id: "claude", label: "Claude Code" }, { id: "codex", label: "Codex" }, { id: "opencode", label: "OpenCode" }, { id: "pi", label: "Pi" },
];

const AGENT_RECHECK_MS = 30_000;
const nativeAddress = (sessionName: string) => sessionName.slice(LOCAL_TERMINAL_SESSION_PREFIX.length);

function nativeComputerId(address: string): string {
  const slash = address.indexOf("/");
  return slash < 0 ? "local" : `ssh:${address.slice(0, slash)}`;
}

/**
 * Which agents This Mac's login shell can start (L3.1); null when the check is unavailable, so no card shows.
 * Re-checked on window focus and every 30 s while wanted, so an agent installed meanwhile turns into Start.
 */
function useFirstAgents(wanted: boolean): readonly FirstAgentOption[] | null {
  const [agents, setAgents] = useState<readonly FirstAgentOption[] | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    let check = 0;
    const load = () => {
      const current = ++check;
      invoke("local-terminal:agents", {}).then(
        (result) => {
          if (!live || current !== check) return;
          setAgents(result.status === "ready" ? FIRST_AGENTS.map((agent) => ({ ...agent, installed: result.agents[agent.id] === true })) : null);
        },
        (error: unknown) => {
          console.warn("[first-run] agent check unavailable:", error instanceof Error ? error.name : "UnknownError");
          if (live && current === check) setAgents(null);
        },
      );
    };
    load();
    const timer = setInterval(load, AGENT_RECHECK_MS);
    window.addEventListener("focus", load);
    return () => { live = false; clearInterval(timer); window.removeEventListener("focus", load); };
  }, [wanted]);
  return agents;
}

export interface SignedOutStudioProps {
  onSignIn: () => void;
  onAddSsh: () => void;
  sshState: SshMachinesState;
  terminalTabs: ReturnType<typeof useSignedOutTerminalTabs>;
}

interface SignedOutPaneTab {
  id: string;
  key: string;
  terminals: string[];
  title: string;
  herdrRef?: StudioHerdrPaneRef;
}

/**
 * Signed-out Studio on This Mac (Figma 3a.6 `3041:6024`, 6.6 `3070:23514`, R32): This Mac and SSH
 * machines, a quiet sign-in card, and "Not signed in" in the status bar. No platform call is made here.
 */
export function SignedOutStudio({ onSignIn, onAddSsh, sshState, terminalTabs }: SignedOutStudioProps) {
  const platform = typeof navigator === "undefined" ? "" : navigator.platform;
  const isFlagOn = useDesktopFlagLookup();
  const showTerminalLooks = isFlagOn("studio_v2_terminals");
  const firstLook = useFirstTerminalLook(showTerminalLooks);
  const layout = useStudioShell((s) => s.layout);
  const setLayout = useStudioShell((s) => s.setLayout);
  const local = useLocalTerminals();
  const deviceId = useStudioDeviceId();
  const herdrPanes = useSignedOutHerdrPanes(deviceId, terminalTabs.openIds);
  const nativeProjects = useNativeStudioProjects(deviceId);
  const observe = useFirstRun((s) => s.observe);
  const checklistFacts = useFirstRun((s) => s.state.facts);
  const { openIds, activeId, closeTab } = terminalTabs;
  const [projectTab, setProjectTab] = useState<{ id: string; title: string; ref: NonNullable<ReturnType<typeof studioProjectPageRef>> } | null>(null);
  const [projectActive, setProjectActive] = useState(false);
  const activeProject = useRef<string | null>(null);
  const focusProject = (id: string | null) => { activeProject.current = id; setProjectActive(id !== null); };
  const openTerminal = (id: string) => { focusProject(null); terminalTabs.openTerminal(id); };
  const setActiveId = (id: string) => { focusProject(null); terminalTabs.setActiveId(id); };
  const { checkoutForTab, remember: rememberCheckout, retire: retireCheckout } = useDesktopProjectCheckoutOccurrences(
    projectTab ? [projectTab] : [], projectActive ? projectTab?.id ?? null : null,
  );
  const trees = useStudioPaneTrees((state) => state.trees);
  const mountId = useId();
  const signedOutPaneTabId = (id: string) => `signed-out:${mountId}:${id}`;
  const [sidebarScope, setSidebarScope] = useState<StudioSidebarV1Scope>(STUDIO_SIDEBAR_ALL);
  const [sidebarSource] = useState(createSessionUiConfigSource);
  const sidebarUi = useUiConfig(sidebarSource, "sidebar");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState("");
  const [agentPromptDismissed, setAgentPromptDismissed] = useState(false);
  const [startingAgent, setStartingAgent] = useState<LocalTerminalAgent | null>(null);
  const [lookTerminalId, setLookTerminalId] = useState<string | null>(null);
  useStudioRootAttributes(true, undefined, useDesktopStudioMaterial());
  useStudioActiveViewMarker(true);

  const facts = local.state.status === "ready" ? local.state.facts : NO_FACTS;
  const machines = sshState.status === "ready" ? sshState.machines : NO_MACHINES;
  const computers = useMemo(() => localStudioComputers(platform, facts, machines), [platform, facts, machines]);
  const byId = useMemo(() => new Map(facts.map((fact) => [fact.id, fact])), [facts]);
  const sidebar = useMemo(() => {
    const now = Date.now();
    const sources = localStudioSidebarComputers(computers, byId, now);
    return { computers: sources.map((computer) => withDiscoveredHerdrPanes(
      withAcceptedNativeProjects(withNativeFolders(computer, facts), nativeProjects.projects), herdrPanes)), now };
  }, [computers, byId, facts, nativeProjects.projects, herdrPanes]);
  const selectedComputer = sidebarScopeComputer(sidebarScope);
  const activeScope = selectedComputer !== "all" && !computers.some((computer) => computer.id === selectedComputer)
    ? STUDIO_SIDEBAR_ALL : sidebarScope;
  const activeSelection = sidebarScopeComputer(activeScope);
  const visibleComputers = activeSelection === "all" ? sidebar.computers : sidebar.computers.filter((computer) => computer.id === activeSelection);
  const sidebarV1 = useMemo(() => buildStudioSidebarV1(sidebarUi.config, sidebar, activeScope, { collapsed, filter: search }),
    [sidebarUi.config, sidebar, activeScope, collapsed, search]);
  const tabs = openIds.flatMap<SignedOutPaneTab>((id) => {
    if (isStudioHerdrPane(id)) {
      const pane = herdrPanes.get(id);
      return pane ? [{ id, key: id, terminals: [id], title: pane.terminal.title, herdrRef: pane.ref }] : [];
    }
    const origin = localSessionName(id);
    const saved = trees[signedOutPaneTabId(id)];
    const terminals = saved?.origin === origin ? leaves(saved.tab.root).map((pane) => pane.terminal) : [origin];
    const representative = terminals.includes(origin) && byId.has(id)
      ? origin
      : terminals.find((terminal) => byId.has(nativeAddress(terminal))) ?? (byId.has(id) ? origin : undefined);
    if (!representative) return [];
    const address = nativeAddress(representative);
    return [{ id, key: representative, terminals, title: nativeTerminalDisplayName(address, byId.get(address)) }];
  });
  useEffect(() => {
    for (const id of openIds) if (isStudioHerdrPane(id) && !herdrPanes.has(id)) closeTab(id);
  }, [closeTab, herdrPanes, openIds]);
  const activeTab = tabs.find(({ id }) => id === activeId);
  const activeAddress = activeTab?.herdrRef ? activeTab.id : activeTab ? nativeAddress(activeTab.key) : activeId;
  const computerForTerminal = (id: string) => isStudioHerdrPane(id) ? "local" : nativeComputerId(id);
  const activeComputer = activeAddress ? sidebar.computers.find((computer) => computer.id === computerForTerminal(activeAddress)) : undefined;
  const activeTree = activeId ? trees[signedOutPaneTabId(activeId)]?.tab : undefined;
  const focused = activeTree ? leaves(activeTree.root).find(({ id }) => id === activeTree.focus) : undefined;
  const focusedAddress = focused && byId.has(nativeAddress(focused.terminal)) ? nativeAddress(focused.terminal) : activeAddress;
  const selectedKey = focusedAddress && activeComputer ? sidebarTerminalKey(activeComputer.id, focusedAddress) : null;
  const terminalSpace = (id: string) => {
    const external = herdrPanes.get(id)?.terminal.workspaceTab;
    return external ? { id: external.workspaceId, name: external.workspaceName } : byId.get(id)?.space;
  };
  const activeSpace = activeAddress ? terminalSpace(activeAddress) : undefined;
  const spaceComputer = activeAddress ? computers.find((computer) => computer.id === computerForTerminal(activeAddress)) : undefined;
  const space = activeSpace?.name && spaceComputer
    ? { label: activeSpace.name, machine: spaceComputer.label, color: defaultSpaceColor(activeSpace.name) }
    : null;
  const paneTabs = activeSpace && spaceComputer
    ? tabs.filter(({ key, herdrRef }) => {
      const id = herdrRef ? key : nativeAddress(key);
      return computerForTerminal(id) === spaceComputer.id && terminalSpace(id)?.id === activeSpace.id;
    })
    : tabs;
  const describe = (sessionName: string): StudioPaneDescription => {
    const external = herdrPanes.get(sessionName)?.terminal;
    if (external) return { title: external.title, agent: external.foregroundAgent, status: external.status,
      computer: { name: computers[0]!.label, kind: "local", connection: "connected" } };
    const id = nativeAddress(sessionName);
    const fact = byId.get(id);
    const computer = computers.find((entry) => entry.id === nativeComputerId(id));
    const presence = terminalPresence(sessionName, [], facts);
    return {
      ...presence,
      title: nativeTerminalDisplayName(id, fact),
      cwd: fact?.currentFolder?.cwd ?? fact?.folder,
      computer: computer ? { name: computer.label, kind: computer.kind, connection: computer.connection } : undefined,
    };
  };
  const closeProject = () => {
    if (projectTab) retireCheckout(projectTab.id);
    focusProject(null);
    setProjectTab(null);
  };
  const openProject = ({ projectId, title, accepted }: DesktopProjectOpen) => {
    const ref = studioProjectPageRef(projectId);
    if (!ref) return false;
    const id = `project:${projectId}`;
    setProjectTab({ id, title, ref });
    focusProject(id);
    if (accepted) rememberCheckout(id, accepted, () => activeProject.current === id, (session) => openTerminal(nativeAddress(session)));
    return true;
  };
  const projectForScope = (scope: SidebarScope) => scope.kind === "project" && isNativeProjectComputer(scope.computerId)
    ? nativeProjects.projects.find(({ projectId, homeComputerId }) => projectId === scope.id && homeComputerId === scope.computerId) : undefined;
  const nativeProject = useNativeProjectIngress({ deviceId, computerName: computers[0]?.label ?? "This computer",
    computers, machines, scopeKey: studioSidebarV1ScopeKey(activeScope), selectedComputerId: activeSelection, focusedComputerId: activeComputer?.id,
    foreground: projectActive ? projectTab?.id ?? null : activeId,
    readFocusedPane: () => !projectActive && activeId ? projectFocusedPane(signedOutPaneTabId(activeId)) : null,
    openProject, onAcceptedHome: nativeProjects.onAcceptedHome });
  const nativeProjectHost = useMemo(() => ({ ...nativeProject.host, checkoutForTab }), [nativeProject.host, checkoutForTab]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  useDesktopOpenFolderCommand(() => nativeProject.open());
  const folderCommands = useStudioCommandItems(isFlagOn).filter(({ id }) => id === "command:studio.open-folder");
  useEffect(() => onEvent("shortcut:action", ({ id, phase }) => {
    if (id === "nav.palette" && phase !== "up") setPaletteOpen((open) => !open);
  }), []);
  const closeConfirmId = `signed-out-end:${mountId}`;
  const closeForeground = projectActive ? closeProject : activeTab?.herdrRef ? () => closeTab(activeTab.id) : undefined;
  const endTerminal = useSignedOutTerminalClose(closeConfirmId, terminalTabs, signedOutPaneTabId, byId, describe, closeForeground);
  const endRow = (address: string) => {
    const name = localSessionName(address);
    const owner = openIds.find((id) => {
      const tree = useStudioPaneTrees.getState().trees[signedOutPaneTabId(id)]?.tab;
      return tree ? leaves(tree.root).some((pane) => pane.terminal === name) : id === address;
    });
    endTerminal(name, owner);
  };
  const tabRow = (sessionName: string): TerminalSidebarRow | undefined => {
    const pane = describe(sessionName);
    if (!pane.computer) return undefined;
    return { key: sessionName, name: pane.title, agent: pane.agent ?? undefined, status: pane.status === "working" ? "working" : undefined,
      machine: { id: isStudioHerdrPane(sessionName) ? "local" : nativeComputerId(nativeAddress(sessionName)), name: pane.computer.name, remote: pane.computer.kind === "ssh" } };
  };
  const wantsLook = !projectActive && showTerminalLooks && lookTerminalId !== null && activeId === lookTerminalId && firstLook.selection === null;
  const wantsAgentPrompt = !projectActive && !wantsLook && !activeTab?.herdrRef && tabs.length > 0 && !agentPromptDismissed && !checklistFacts.includes("agent-started");
  const firstAgents = useFirstAgents(wantsAgentPrompt);
  const health = fleetHealth(computers.map((c) => ({ id: c.id, label: c.label, connection: c.connection })), false);

  const lastMachine = useRef<string | undefined>(undefined);
  const newTerminal = async (machine?: string) => {
    lastMachine.current = machine;
    const id = await local.create(machine ? { machine } : {});
    if (!id) return;
    if (!machine && showTerminalLooks && !checklistFacts.includes("terminal-opened")) setLookTerminalId(id);
    openTerminal(id);
  };
  const newTerminalInComputer = (computerId: string) => void newTerminal(computerId.startsWith("ssh:") ? computerId.slice(4) : undefined);
  const focusTerminal = () => {
    if (activeId && activeComputer) return openTerminal(activeId);
    const available = visibleComputers.flatMap((computer) => computer.terminals).find(({ id }) => !isStudioHerdrPane(id));
    if (available) return openTerminal(available.id);
    newTerminalInComputer(activeSelection);
  };
  // L3.1: the first agent runs in its own visible tab; the fact is recorded only once that tab exists.
  const startAgent = async (agent: LocalTerminalAgent) => {
    setStartingAgent(agent);
    try {
      const id = await local.create({ agent });
      if (id) {
        openTerminal(id);
        observe("agent-started");
      }
    } finally {
      setStartingAgent(null);
    }
  };
  // Failures always show with a way forward (never a silent button): a failed start, or an unreachable service.
  const startFailed = localTerminalNoticeText(local.notice, local.createFailure);
  const serviceDown = local.state.status !== "ready" && local.state.status !== "loading";
  const failure = startFailed
    ? { text: startFailed, retry: () => void newTerminal(lastMachine.current) }
    : serviceDown ? { text: "Couldn't reach This computer's terminal service. Try again.", retry: local.retry } : null;
  const openRow = (row: SidebarRow) => {
    if (row.type === "session") {
      if (isStudioHerdrPane(row.session.id)) {
        if (herdrPanes.has(row.session.id)) openTerminal(row.session.id);
        return;
      }
      const key = localSessionName(row.session.id);
      for (const id of openIds) {
        const saved = useStudioPaneTrees.getState().trees[signedOutPaneTabId(id)];
        if (saved?.origin !== localSessionName(id)) continue;
        const pane = leaves(saved.tab.root).find((candidate) => candidate.terminal === key);
        if (!pane) continue;
        useStudioPaneTrees.getState().save(signedOutPaneTabId(id), { ...saved, tab: { ...saved.tab, focus: pane.id, zoom: null } });
        setActiveId(id);
        return;
      }
      const tabId = signedOutPaneTabId(row.session.id);
      // The hidden origin still identifies its tab. Restore it beside the surviving pane.
      if (openIds.includes(row.session.id) && useStudioPaneTrees.getState().trees[tabId]?.origin === key) {
        useStudioPaneTrees.getState().requestBeside(tabId, key);
      }
      openTerminal(row.session.id);
    }
    else if (row.type === "computer") setSidebarScope({ kind: "computer", id: row.computer.id });
  };

  useEffect(() => { observe("computer-connected"); }, [observe]);

  return (
    <div className="st-studio-root" data-testid="signed-out-studio">
      <ShellLayout
        sidebarWidth={layout.sidebarWidth}
        sidebarCollapsed={layout.sidebarCollapsed}
        onSidebarWidthChange={(sidebarWidth) => setLayout({ sidebarWidth })}
        titlebar={<Titlebar signedIn={false} trafficLights={desktopTrafficLights()} sidebarCollapsed={layout.sidebarCollapsed} onToggleSidebar={() => setLayout({ sidebarCollapsed: !layout.sidebarCollapsed })} />}
        rail={(
          <nav className="st-rail" aria-label="Studio">
            <RailButton icon={STUDIO_RAIL_ICONS.studio} label="Studio" active={!activeId} onClick={() => {
              setLayout({ sidebarCollapsed: false });
              setSidebarScope(STUDIO_SIDEBAR_ALL);
            }} />
            <RailButton icon={STUDIO_KIND_ICONS.terminal} label="Terminal" active={Boolean(activeId)} onClick={focusTerminal} />
            <RailButton icon={STUDIO_KIND_ICONS.chat} label="Chat (sign in required)" onClick={onSignIn} />
          </nav>
        )}
        banner={failure ? (
          <div className="st-notice" role="alert">
            <span>{failure.text}</span>
            <Button tone="studio" variant="outline" size="sm" onClick={failure.retry}>Try again</Button>
          </div>
        ) : undefined}
        sidebar={(
          <StudioSidebar
            computers={computers} rows={sidebarV1.rows} selection={activeSelection} selectedKey={selectedKey}
            onSelect={(id) => setSidebarScope(id === "all" ? STUDIO_SIDEBAR_ALL : { kind: "computer", id })}
            v1={{ model: sidebarV1, selection: activeScope, onSelect: setSidebarScope,
              onPinScope: (scope, pinned) => { void writeDesktopSidebarScopePin(scope, pinned, sidebarUi.patch); } }}
            signedIn={false} search={search} onSearch={setSearch}
            split={layout.paneSplit} onSplitChange={(paneSplit) => setLayout({ paneSplit })} onOpen={openRow}
            wrapRow={(row, element) => row.type === "session" && byId.has(row.session.id) ? (
              <ContextMenu label="Terminal actions" sections={[{ id: "terminal", items: [{
                id: "end", label: "Close terminal", icon: X, onSelect: () => endRow(row.session.id),
              }] }]}><div style={{ display: "contents" }}>{element}</div></ContextMenu>
            ) : element}
            onToggle={(key) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))}
            onOpenScope={(scope) => { const project = projectForScope(scope); if (project) openProject({ projectId: project.projectId, title: project.name }); }}
            canOpenScope={(scope) => Boolean(projectForScope(scope))}
            onAddProject={() => nativeProject.open()}
            onAddComputer={onAddSsh} onSignIn={onSignIn} onNew={() => newTerminalInComputer(activeSelection)} onNewInComputer={newTerminalInComputer}
          />
        )}
        main={(
          <>
            {projectTab ? <TabBar tabs={[
              ...tabs.map((tab): TabView => {
                const pane = describe(tab.key);
                return { id: tab.id, title: tab.title, kind: "terminal", agent: pane.agent,
                  computer: pane.computer ?? { name: computers[0]!.label, kind: "local", connection: "connected" } };
              }),
              { id: projectTab.id, title: projectTab.title, kind: "project", computer: { name: computers[0]!.label, kind: "local", connection: "connected" } },
            ]} activeId={projectActive ? projectTab.id : activeId}
              onActivate={(id) => { if (id === projectTab.id) focusProject(id); else setActiveId(id); }}
              onClose={(id) => { if (id === projectTab.id) closeProject(); else closeTab(id); }}
              onNew={() => newTerminalInComputer(activeSelection)} /> : <TerminalTabBar tabs={paneTabs} space={space} selectedKey={activeTab?.key ?? null}
              row={tabRow} icon={(row) => <HerdrAgentMark agent={row?.agent} decorative />}
              onSelect={(key) => { const tab = paneTabs.find((item) => item.key === key); if (tab) setActiveId(tab.id); }} onClose={closeTab}
              onNew={tabs.length ? () => newTerminalInComputer(activeSelection) : undefined} />}
            <div className="st-tab-panels">
              <EndTerminalConfirm tabId={closeConfirmId} />
              {projectTab ? <div className="st-tab-panel" role="tabpanel" aria-label={projectTab.title} hidden={!projectActive}>
                <StudioProjectPageContext.Provider value={nativeProjectHost}>
                  <StudioProjectPageSurface tabId={projectTab.id} tabRef={projectTab.ref} active={projectActive} />
                </StudioProjectPageContext.Provider>
              </div> : null}
              {tabs.length === 0 && !projectActive ? (
                <div className="st-empty-with-checklist">
                <EmptyState
                  icon={Terminal}
                  title={`Matrix is ready on ${computers[0]!.label}`}
                  description="Open a local terminal, connect to an SSH server, or run an installed coding agent. No Matrix account needed."
                  actions={<>
                    <Button tone="studio" variant="primary" size="md" onClick={() => void newTerminal()} disabled={local.creating}><Plus aria-hidden />New terminal</Button>
                    <Button tone="studio" variant="outline" size="md" onClick={onAddSsh}>Add an SSH server</Button>
                  </>}
                />
                  <SetupChecklist facts={checklistFacts.filter((fact) => fact !== "signed-in")} />
                </div>
              ) : tabs.map((tab) => (
                <div key={tab.id} className="st-tab-panel" role="tabpanel" aria-label={tab.title} hidden={projectActive || tab.id !== activeId}
                  inert={wantsLook || undefined} style={wantsLook ? { visibility: "hidden" } : undefined}>
                  <StudioPaneActionsContext.Provider value={{ title: tab.title, hideTab: () => closeTab(tab.id),
                    endPane: tab.herdrRef ? undefined : (name) => endTerminal(name, tab.id) }}>
                    <StudioPaneDescribeContext.Provider value={describe}>
                      <StudioTerminalPanes tabId={signedOutPaneTabId(tab.id)} sessionName={tab.herdrRef ? tab.id : localSessionName(tab.id)}
                        active={!projectActive && tab.id === activeId} ownAttachment followAppTheme acceptsFocus={!wantsLook} paneTheme={firstLook.theme}
                        studioHerdrRef={tab.herdrRef} snapshotKeyFor={tab.herdrRef ? undefined : nativeAddress} />
                    </StudioPaneDescribeContext.Provider>
                  </StudioPaneActionsContext.Provider>
                </div>
              ))}
              {wantsLook ? <FirstTerminalLookStep look={firstLook} onSkip={() => setLookTerminalId(null)} /> : null}
              {wantsAgentPrompt && firstAgents ? (
                <FirstAgentPrompt
                  computerLabel={computers[0]!.label}
                  description="Runs free on this computer. Sign in for cloud sync."
                  agents={firstAgents}
                  starting={startingAgent}
                  onStart={(id) => void startAgent(id as LocalTerminalAgent)}
                  onDismiss={() => setAgentPromptDismissed(true)}
                />
              ) : null}
            </div>
          </>
        )}
        statusBar={<StatusBar isFlagOn={isFlagOn} left={<FleetStatus health={health} />} />}
      />
      <StudioFolderBrowserDialog controller={nativeProject.controller} host={nativeProject.browserHost} />
      <StudioPalette open={paletteOpen} onOpenChange={setPaletteOpen} recent={[]} actions={folderCommands} computerLabel={activeComputer?.label ?? computers[0]!.label} />
    </div>
  );
}
