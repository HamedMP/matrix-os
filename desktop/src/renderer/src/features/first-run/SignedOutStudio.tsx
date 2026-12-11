import { useEffect, useMemo, useRef, useState } from "react";
import { localTerminalNoticeText } from "../terminal-window/local-terminal-notices";
import { Plus, Terminal } from "lucide-react";
import { Button } from "@matrix-os/ui";
import type { XtermThemeOptions } from "@matrix-os/terminal-themes";
import {
  buildSidebarModel, DEFAULT_SIDEBAR_CONFIG, EmptyState, FirstAgentPrompt, SetupChecklist, fleetHealth, FleetStatus, RailButton,
  ShellLayout, sidebarTerminalKey, StatusBar, STUDIO_KIND_ICONS, STUDIO_RAIL_ICONS, StudioSidebar, TabBar, Titlebar,
  useStudioActiveViewMarker, useStudioRootAttributes, withNativeFolders, type FirstAgentOption, type SidebarGroupBy, type SidebarRow, type TabView,
} from "@matrix-os/ui/studio";
import { invoke } from "../../lib/operator";
import TerminalView from "../terminal/TerminalView";
import { createPaneAttachManager } from "../terminal/terminal-runtime";
import type { AttachManager } from "../terminal/attach-manager";
import { localSessionName, useLocalTerminals } from "../terminal-window/use-local-terminals";
import type { SshMachinesState } from "../terminal-window/use-ssh-machines";
import { useStudioShell } from "../../stores/studio/studio-shell";
import { desktopTrafficLights, useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";
import { useDesktopStudioMaterial } from "../window/use-native-window-appearance";
import { useFirstRun } from "./first-run-store";
import type { useSignedOutTerminalTabs } from "./use-signed-out-terminal-tabs";
import { useFirstTerminalLook } from "./use-first-terminal-look";
import { FirstTerminalLookStep } from "./FirstTerminalLookStep";
import { localStudioComputers, localStudioSidebarComputers, nativeTerminalDisplayName } from "./local-studio-model";
import type { LocalMachine, LocalTerminalAgent, LocalTerminalFact } from "../../../../shared/local-terminals";

const NO_FACTS: readonly LocalTerminalFact[] = [];
const SIGNED_OUT_LENSES = ["workspace", "computer", "status"] as const;
const SIGNED_OUT_THEN_BY = "none";
const NO_MACHINES: readonly LocalMachine[] = [];
const FIRST_AGENTS: ReadonlyArray<{ id: LocalTerminalAgent; label: string }> = [
  { id: "claude", label: "Claude Code" }, { id: "codex", label: "Codex" }, { id: "opencode", label: "OpenCode" }, { id: "pi", label: "Pi" },
];

const AGENT_RECHECK_MS = 30_000;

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

function LocalPane({ id, active, focused, paneTheme }: { id: string; active: boolean; focused: boolean; paneTheme?: XtermThemeOptions }) {
  const [manager, setManager] = useState<AttachManager | null>(null);
  useEffect(() => {
    const created = createPaneAttachManager();
    // react-doctor-disable-next-line react-doctor/no-derived-state-effect -- an external resource made and disposed with the pane
    setManager(created);
    return () => created.dispose();
  }, []);
  if (!manager) return null;
  return <TerminalView sessionName={localSessionName(id)} snapshotKey={id} attachManager={manager} active={active} focused={focused} followAppTheme paneTheme={paneTheme} />;
}

export interface SignedOutStudioProps {
  onSignIn: () => void;
  onAddSsh: () => void;
  sshState: SshMachinesState;
  terminalTabs: ReturnType<typeof useSignedOutTerminalTabs>;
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
  const observe = useFirstRun((s) => s.observe);
  const checklistFacts = useFirstRun((s) => s.state.facts);
  const { openIds, activeId, openTerminal, closeTab, setActiveId } = terminalTabs;
  const [selection, setSelection] = useState<"all" | string>("all");
  const [groupBy, setGroupBy] = useState<SidebarGroupBy>("workspace");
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
    return { computers: sources.map((computer) => withNativeFolders(computer, facts)), now };
  }, [computers, byId, facts]);
  const activeSelection = computers.some((computer) => computer.id === selection) ? selection : "all";
  const visibleComputers = useMemo(() => activeSelection === "all" ? sidebar.computers : sidebar.computers.filter((computer) => computer.id === activeSelection), [sidebar, activeSelection]);
  const rows = useMemo(() => buildSidebarModel({ ...DEFAULT_SIDEBAR_CONFIG, groupBy, thenBy: SIGNED_OUT_THEN_BY }, { ...sidebar, computers: visibleComputers }, { collapsed, filter: search }).rows,
    [groupBy, sidebar, visibleComputers, collapsed, search]);
  const activeComputer = activeId ? visibleComputers.find((computer) => computer.terminals.some((terminal) => terminal.id === activeId)) : undefined;
  const selectedKey = activeId && activeComputer ? sidebarTerminalKey(activeComputer.id, activeId) : null;
  const tabs: TabView[] = openIds.filter((id) => byId.has(id)).map((id) => {
    const machine = id.includes("/") ? id.slice(0, id.indexOf("/")) : null;
    return {
      id, title: nativeTerminalDisplayName(byId.get(id)), kind: "terminal", badge: byId.get(id)?.status === "working" ? "working" : "none",
      computer: { name: machine ?? computers[0]!.label, kind: machine ? "ssh" : "local", connection: "connected" },
    };
  });
  const wantsLook = showTerminalLooks && lookTerminalId !== null && activeId === lookTerminalId && firstLook.selection === null;
  const wantsAgentPrompt = !wantsLook && tabs.length > 0 && !agentPromptDismissed && !checklistFacts.includes("agent-started");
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
    const available = visibleComputers.find((computer) => computer.terminals.length > 0)?.terminals[0];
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
    if (row.type === "session") openTerminal(row.session.id);
    else if (row.type === "computer") setSelection(row.computer.id);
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
              setSelection("all");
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
            computers={computers} rows={rows} selection={activeSelection} onSelect={setSelection} selectedKey={selectedKey}
            signedIn={false} search={search} onSearch={setSearch} groupBy={groupBy} groupByOptions={SIGNED_OUT_LENSES} onGroupByChange={setGroupBy} thenBy={SIGNED_OUT_THEN_BY}
            split={layout.paneSplit} onSplitChange={(paneSplit) => setLayout({ paneSplit })} onOpen={openRow}
            onToggle={(key) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))}
            onAddComputer={onAddSsh} onSignIn={onSignIn} onNew={() => newTerminalInComputer(activeSelection)} onNewInComputer={newTerminalInComputer}
          />
        )}
        main={(
          <>
            <TabBar tabs={tabs} activeId={activeId} onActivate={setActiveId} onClose={closeTab} onNew={() => void newTerminal()} />
            <div className="st-tab-panels">
              {tabs.length === 0 ? (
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
                <div key={tab.id} className="st-tab-panel" role="tabpanel" aria-labelledby={`st-tab-${tab.id}`} hidden={tab.id !== activeId}
                  inert={wantsLook || undefined} style={wantsLook ? { visibility: "hidden" } : undefined}>
                  <LocalPane id={tab.id} active={tab.id === activeId} focused={tab.id === activeId && !wantsLook} paneTheme={firstLook.theme} />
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
    </div>
  );
}
