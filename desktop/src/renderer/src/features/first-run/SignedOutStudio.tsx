import { useEffect, useMemo, useRef, useState } from "react";
import { localTerminalNoticeText } from "../terminal-window/local-terminal-notices";
import { Plus, Terminal } from "lucide-react";
import { Button } from "@matrix-os/ui";
import {
  buildSessionTree, EmptyState, SetupChecklist, fleetHealth, FleetStatus, Rail, ShellLayout, StatusBar, StudioSidebar, TabBar, Titlebar,
  useStudioActiveViewMarker, useStudioRootAttributes, type SidebarRow, type TabView,
} from "@matrix-os/ui/studio";
import TerminalView from "../terminal/TerminalView";
import { createPaneAttachManager } from "../terminal/terminal-runtime";
import type { AttachManager } from "../terminal/attach-manager";
import { localSessionName, useLocalTerminals } from "../terminal-window/use-local-terminals";
import { useSshMachines } from "../terminal-window/use-ssh-machines";
import { useStudioShell } from "../../stores/studio/studio-shell";
import { desktopStudioMaterial, desktopTrafficLights, useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";
import { useFirstRun } from "./first-run-store";
import { localStudioComputers } from "./local-studio-model";
import type { LocalMachine, LocalTerminalFact } from "../../../../shared/local-terminals";

const NO_FACTS: readonly LocalTerminalFact[] = [];
const SIGNED_OUT_RAIL: readonly string[] = ["studio"];
const NO_MACHINES: readonly LocalMachine[] = [];

function LocalPane({ id, active }: { id: string; active: boolean }) {
  const [manager, setManager] = useState<AttachManager | null>(null);
  useEffect(() => {
    const created = createPaneAttachManager();
    // react-doctor-disable-next-line react-doctor/no-derived-state-effect -- an external resource made and disposed with the pane
    setManager(created);
    return () => created.dispose();
  }, []);
  if (!manager) return null;
  return <TerminalView sessionName={localSessionName(id)} snapshotKey={id} attachManager={manager} active={active} focused={active} followAppTheme />;
}

export interface SignedOutStudioProps { onSignIn: () => void; onAddSsh: () => void }

/**
 * Signed-out Studio on This Mac (Figma 3a.6 `3041:6024`, 6.6 `3070:23514`, R32): This Mac and SSH
 * machines, a quiet sign-in card, and "Not signed in" in the status bar. No platform call is made here.
 */
export function SignedOutStudio({ onSignIn, onAddSsh }: SignedOutStudioProps) {
  const platform = typeof navigator === "undefined" ? "" : navigator.platform;
  const isFlagOn = useDesktopFlagLookup();
  const layout = useStudioShell((s) => s.layout);
  const setLayout = useStudioShell((s) => s.setLayout);
  const local = useLocalTerminals();
  const ssh = useSshMachines();
  const observe = useFirstRun((s) => s.observe);
  const checklistFacts = useFirstRun((s) => s.state.facts);
  const [openIds, setOpenIds] = useState<string[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selection, setSelection] = useState<"all" | string>("all");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState("");
  useStudioRootAttributes(true, undefined, desktopStudioMaterial());
  useStudioActiveViewMarker(true);

  const facts = local.state.status === "ready" ? local.state.facts : NO_FACTS;
  const machines = ssh.state.status === "ready" ? ssh.state.machines : NO_MACHINES;
  const computers = useMemo(() => localStudioComputers(platform, facts, machines), [platform, facts, machines]);
  const rows = useMemo(() => buildSessionTree({ computers, selection, collapsed, filter: search }), [computers, selection, collapsed, search]);
  const byId = useMemo(() => new Map(facts.map((fact) => [fact.id, fact])), [facts]);
  const tabs: TabView[] = openIds.filter((id) => byId.has(id)).map((id) => {
    const machine = id.includes("/") ? id.slice(0, id.indexOf("/")) : null;
    return {
      id, title: byId.get(id)?.title || "Terminal", kind: "terminal", badge: byId.get(id)?.status === "working" ? "working" : "none",
      computer: { name: machine ?? computers[0]!.label, kind: machine ? "ssh" : "local", connection: "connected" },
    };
  });
  const health = fleetHealth(computers.map((c) => ({ id: c.id, label: c.label, connection: c.connection })), false);

  const openTerminal = (id: string) => {
    setOpenIds((ids) => (ids.includes(id) ? ids : [...ids, id].slice(-50)));
    setActiveId(id);
    observe("terminal-opened");
  };
  const lastMachine = useRef<string | undefined>(undefined);
  const newTerminal = async (machine?: string) => {
    lastMachine.current = machine;
    const id = await local.create(machine ? { machine } : {});
    if (id) openTerminal(machine ? `${machine}/${id}` : id);
  };
  // Failures always show with a way forward (never a silent button): a failed start, or an unreachable service.
  const startFailed = localTerminalNoticeText(local.notice, local.createFailure);
  const serviceDown = local.state.status !== "ready" && local.state.status !== "loading";
  const failure = startFailed
    ? { text: startFailed, retry: () => void newTerminal(lastMachine.current) }
    : serviceDown ? { text: "Couldn't reach this Mac's terminal service. Try again.", retry: local.retry } : null;
  const closeTab = (id: string) => {
    const next = openIds.filter((x) => x !== id);
    setOpenIds(next);
    if (activeId === id) setActiveId(next.at(-1) ?? null);
  };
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
        // Everything else on the rail needs an account; offering it here would be a button that does nothing.
        rail={<Rail activeId="studio" isFlagOn={isFlagOn} only={SIGNED_OUT_RAIL} onSelect={() => undefined} />}
        banner={failure ? (
          <div className="st-notice" role="alert">
            <span>{failure.text}</span>
            <Button tone="studio" variant="outline" size="sm" onClick={failure.retry}>Try again</Button>
          </div>
        ) : undefined}
        sidebar={(
          <StudioSidebar
            computers={computers} rows={rows} selection={selection} onSelect={setSelection} signedIn={false} search={search} onSearch={setSearch}
            split={layout.paneSplit} onSplitChange={(paneSplit) => setLayout({ paneSplit })} onOpen={openRow}
            onToggle={(key) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))}
            onAddComputer={onAddSsh} onSignIn={onSignIn} onNew={() => void newTerminal()}
            onNewInComputer={(computerId) => void newTerminal(computerId.startsWith("ssh:") ? computerId.slice(4) : undefined)}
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
                  description="No account, no email. Terminals, projects and coding agents work right away."
                  actions={<>
                    <Button tone="studio" variant="primary" size="md" onClick={() => void newTerminal()} disabled={local.creating}><Plus aria-hidden />New terminal</Button>
                    <Button tone="studio" variant="outline" size="md" onClick={onAddSsh}>Add an SSH server</Button>
                  </>}
                />
                  <SetupChecklist facts={checklistFacts} />
                </div>
              ) : tabs.map((tab) => (
                <div key={tab.id} className="st-tab-panel" role="tabpanel" aria-labelledby={`st-tab-${tab.id}`} hidden={tab.id !== activeId}>
                  <LocalPane id={tab.id} active={tab.id === activeId} />
                </div>
              ))}
            </div>
          </>
        )}
        statusBar={<StatusBar isFlagOn={isFlagOn} left={<FleetStatus health={health} />} />}
      />
    </div>
  );
}
