import { terminalDisplayName } from "@matrix-os/ui/studio/model";
import { RefreshCw, SquareTerminal } from "@renderer/lib/hugeicons";
import { systemTerminalLabel } from "@renderer/lib/platform-labels";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Button, Dialog, EmptyState } from "../../design/primitives";
import RetainedPane from "../../design/RetainedPane";
import { categoryMessage } from "../../../../shared/app-error";
import {
  isValidShellDisplayName,
  type ShellSessionSummary,
  useShellSessions,
} from "../../stores/shell-sessions";
import { useConnection } from "../../stores/connection";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { useTabs } from "../../stores/tabs";
import {
  reconcileShellSessionSnapshot,
  syncShellSessions,
} from "../../lib/shell-session-sync";
import TerminalView from "./TerminalView";
import { TerminalSessionHeader, TerminalSessionDetails } from "./TerminalSessionHeader";
import { TerminalSessionSidebar } from "./TerminalSessionSidebar";
import { DesktopTerminalSharing } from "./DesktopTerminalSharing";
import { TerminalSidebarLayout } from "./TerminalSidebarLayout";
import { useTerminalAppearance } from "../../stores/terminal-appearance";
import { useTerminalAgentEvents } from "../../stores/terminal-agent-events";
import { mergeTerminalAgentStatus } from "@matrix-os/ui/terminal-agents";
import { DesktopHerdrSessions } from "./DesktopHerdrSessions";
import { herdrDesktopSessionFromRefKey } from "./herdr-desktop-session";
import { StudioHostedTerminalFactsContext } from "../studio/studio-pane-context";
import { StudioTerminalPane } from "../studio/StudioTerminalPane";
import { StudioTerminalPanes } from "../studio/StudioTerminalPanes";
import { closeStudioTab } from "../studio/studio-actions";
import {
  parseTerminalAgentStatuses,
  terminalAgentCreateOptions,
  UNKNOWN_TERMINAL_AGENT_STATUSES,
  type TerminalAgentMenuAction,
  type TerminalAgentOption,
} from "./terminal-agent-options";

const RENAME_HELP = "Use a name between 1 and 120 characters.";
const SESSION_START_FORMATTER = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const MAX_PRESERVED_TERMINALS = 8;

function displayName(shell: ShellSessionSummary): string {
  return shell.subtitle?.trim() || shell.tabId || shell.name;
}

function attachCommand(shell: ShellSessionSummary): string {
  if (shell.attachCommand) return shell.attachCommand;
  if (shell.tabId) {
    return `matrix shell connect --project ${shell.projectId ?? "main"} --tab ${shell.tabId}`;
  }
  return `matrix shell connect ${shell.name}`;
}
function shellStatusLabel(shell: ShellSessionSummary): string {
  if (shell.status === "exited" || shell.visualStatus === "finished") return "Closed";
  if (shell.status === "degraded" || shell.visualStatus === "waiting") return "Waiting";
  return "Active";
}



function mostRecentShell(sessions: ShellSessionSummary[]): ShellSessionSummary | null {
  return sessions.reduce<ShellSessionSummary | null>((latest, session) => {
    if (!latest) return session;
    const latestActivity = Date.parse(latest.updatedAt ?? latest.createdAt ?? "");
    const sessionActivity = Date.parse(session.updatedAt ?? session.createdAt ?? "");
    return Number.isFinite(sessionActivity) && (!Number.isFinite(latestActivity) || sessionActivity > latestActivity)
      ? session
      : latest;
  }, null);
}

function sessionStart(createdAt: string | undefined): string {
  if (!createdAt) return "an unknown time";
  const timestamp = Date.parse(createdAt);
  if (!Number.isFinite(timestamp)) return "an unknown time";
  return SESSION_START_FORMATTER.format(timestamp);
}

function normalizeBusyNames(names: string[]): string[] {
  return names.filter((name, index) => name.length > 0 && names.indexOf(name) === index);
}

function SelectedTerminalSharing({ session }: { session: ShellSessionSummary | null | undefined }) {
  if (!session || session.status === "exited") return null;
  return <DesktopTerminalSharing terminalId={session.name} />;
}

// react-doctor-disable-next-line react-doctor/no-high-complexity-react-function -- The pre-existing session orchestration coordinates retained xterm panes, rename/delete recovery, and external open requests. Splitting the existing lifecycle state belongs in a focused refactor with its own regression coverage.
export default function TerminalsTab({
  active = true,
  visible = active,
  visualScale = 1,
  studioTabId,
}: {
  active?: boolean;
  visible?: boolean;
  visualScale?: number;
  studioTabId?: string;
}) {
  const studioFacts = useContext(StudioHostedTerminalFactsContext);
  const api = useConnection((s) => s.api);
  const runtimeSlot = useConnection((s) => s.runtimeSlot);
  const shells = useShellSessions((s) => s.sessions);
  const agentTabs = useTerminalAgentEvents((s) => s.tabs);
  const listedShells = useMemo(() => mergeTerminalAgentStatus(shells, agentTabs), [shells, agentTabs]);
  const loading = useShellSessions((s) => s.loading);
  const creating = useShellSessions((s) => s.creating);
  const error = useShellSessions((s) => s.error);
  const loadSequence = useShellSessions((s) => s.loadSequence);
  const authoritativeRevision = useShellSessions((s) => s.authoritativeRevision);
  const create = useShellSessions((s) => s.create);
  const deleteSession = useShellSessions((s) => s.deleteSession);
  const rename = useShellSessions((s) => s.rename);
  const patchUiState = useShellSessions((s) => s.patchUiState);
  const terminalSessionRequest = useTabs((s) => s.terminalSessionRequest);
  const consumeTerminalSessionRequest = useTabs((s) => s.consumeTerminalSessionRequest);
  const terminalsTabId = useTabs((s) => s.tabs.find((tab) => tab.kind === "terminals")?.id);
  const renameTab = useTabs((s) => s.renameTab);
  const loadTerminalAppearance = useTerminalAppearance((s) => s.load);
  // The account terminal look (spec 2772 B1/B2); a no-op while studio_v2_terminals is off.
  const [controlsHost, setControlsHost] = useState<HTMLDivElement | null>(null);
  const [selectedName, setSelectedName] = useState<string | null>(() => mostRecentShell(shells)?.name ?? null);
  const [liveSessionName, setLiveSessionName] = useState<string | null>(null);
  const [openedSessionNames, setOpenedSessionNames] = useState<string[]>([]);
  // Herdr sessions are never in the Matrix session list (spec 2701); the ones
  // opened here are kept beside it so selection and headers can find them.
  const [herdrOpened, setHerdrOpened] = useState<ShellSessionSummary[]>([]);
  const knownShells = useMemo(() => [...shells, ...herdrOpened], [shells, herdrOpened]);
  const [busyNames, setBusyNames] = useState<string[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<ShellSessionSummary | null>(null);
  const [renamingName, setRenamingName] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [agentInventory, setAgentInventory] = useState(() => ({
    api,
    runtimeSlot,
    statuses: { ...UNKNOWN_TERMINAL_AGENT_STATUSES },
    checking: false,
  }));
  const agentStatusRequestRef = useRef(0);
  const agentInventoryIsCurrent = agentInventory.api === api
    && agentInventory.runtimeSlot === runtimeSlot;
  const agentStatuses = agentInventoryIsCurrent
    ? agentInventory.statuses
    : UNKNOWN_TERMINAL_AGENT_STATUSES;
  const checkingAgentStatuses = agentInventoryIsCurrent && agentInventory.checking;

  useEffect(() => {
    agentStatusRequestRef.current += 1;
    setAgentInventory({
      api,
      runtimeSlot,
      statuses: { ...UNKNOWN_TERMINAL_AGENT_STATUSES },
      checking: false,
    });
  }, [api, runtimeSlot]);

  useEffect(() => {
    void loadTerminalAppearance(api);
  }, [api, loadTerminalAppearance]);

  useEffect(() => {
    if (loading || error || authoritativeRevision === 0) return;
    const liveNames = new Set(knownShells.map((shell) => shell.name));
    setOpenedSessionNames((current) => {
      const retained = current.filter((name) => liveNames.has(name));
      return retained.length === current.length ? current : retained;
    });
    setLiveSessionName((current) => current && liveNames.has(current) ? current : null);
    setSelectedName((current) => current && liveNames.has(current) ? current : null);
  }, [authoritativeRevision, error, loading, knownShells]);

  const latestShell = useMemo(() => mostRecentShell(shells), [shells]);
  const selected = selectedName && knownShells.some((shell) => shell.name === selectedName)
    ? selectedName
    : latestShell?.name ?? null;
  const visibleSessionNames = useMemo(() => {
    if (!selected || openedSessionNames.includes(selected)) return openedSessionNames;
    return [...openedSessionNames, selected].slice(-MAX_PRESERVED_TERMINALS);
  }, [openedSessionNames, selected]);

  useEffect(() => {
    if (!terminalsTabId) return;
    renameTab(terminalsTabId, "Terminal");
  }, [renameTab, terminalsTabId]);

  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selected;
  const renamingNameRef = useRef<string | null>(null);
  renamingNameRef.current = renamingName;
  const busyNamesRef = useRef<string[]>([]);
  busyNamesRef.current = busyNames;
  const missingRequestRefreshRef = useRef<{ requestId: number; afterSequence: number } | null>(null);

  const isShellBusy = (name: string) => busyNames.includes(name);

  const markShellsBusy = (names: string[]): boolean => {
    const namesToMark = normalizeBusyNames(names);
    if (namesToMark.some((name) => busyNamesRef.current.includes(name))) return false;
    setBusyNames((current) => [
      ...current,
      ...namesToMark.filter((name) => !current.includes(name)),
    ]);
    return true;
  };

  const markShellBusy = (name: string): boolean => markShellsBusy([name]);

  const clearShellsBusy = (names: string[]) => {
    const namesToClear = normalizeBusyNames(names);
    setBusyNames((current) => current.filter((busyName) => !namesToClear.includes(busyName)));
  };

  const clearShellBusy = (name: string) => clearShellsBusy([name]);

  const createShell = async () => {
    if (!api || creating) return;
    const created = await create(api);
    if (!created) return;
    showShellDetail(created);
  };

  const refreshAgentStatuses = useCallback(async () => {
    if (!api || checkingAgentStatuses) return;
    const requestId = agentStatusRequestRef.current + 1;
    agentStatusRequestRef.current = requestId;
    const requestApi = api;
    const requestRuntimeSlot = runtimeSlot;
    setAgentInventory((current) => ({
      api: requestApi,
      runtimeSlot: requestRuntimeSlot,
      statuses: current.api === requestApi && current.runtimeSlot === requestRuntimeSlot
        ? current.statuses
        : { ...UNKNOWN_TERMINAL_AGENT_STATUSES },
      checking: true,
    }));
    try {
      const statuses = parseTerminalAgentStatuses(await requestApi.get("/api/agents"));
      if (agentStatusRequestRef.current === requestId) {
        setAgentInventory({ api: requestApi, runtimeSlot: requestRuntimeSlot, statuses, checking: true });
      }
    } catch (err: unknown) {
      console.warn("[terminal] Failed to load agent status:", err instanceof Error ? err.message : String(err));
    } finally {
      if (agentStatusRequestRef.current === requestId) {
        setAgentInventory((current) => (
          current.api === requestApi && current.runtimeSlot === requestRuntimeSlot
            ? { ...current, checking: false }
            : current
        ));
      }
    }
  }, [api, checkingAgentStatuses, runtimeSlot]);

  const createAgentSession = async (option: TerminalAgentOption, action: TerminalAgentMenuAction) => {
    if (!api || creating) return;
    const created = await create(api, terminalAgentCreateOptions(option, action));
    if (created) showShellDetail(created);
  };

  const showShellDetail = useCallback((shell: ShellSessionSummary) => {
    setOpenedSessionNames((current) => [
      ...current.filter((name) => name !== shell.name),
      shell.name,
    ].slice(-MAX_PRESERVED_TERMINALS));
    setLiveSessionName(shell.name);
    setSelectedName(shell.name);
    if (shell.latestSeq !== undefined && shell.latestSeq !== null && shell.lastSeenSeq !== shell.latestSeq && api) {
      void patchUiState(api, shell.name, { lastSeenSeq: shell.latestSeq });
    }
  }, [api, patchUiState]);

  const openHerdrSession = useCallback((shell: ShellSessionSummary) => {
    setHerdrOpened((current) => [...current.filter((known) => known.name !== shell.name), shell].slice(-MAX_PRESERVED_TERMINALS));
    showShellDetail(shell);
  }, [showShellDetail]);

  useEffect(() => {
    if (!latestShell || (selectedName && liveSessionName)) return;
    const selectedShell = selectedName
      ? knownShells.find((shell) => shell.name === selectedName)
      : latestShell;
    if (selectedShell) showShellDetail(selectedShell);
  }, [latestShell, liveSessionName, selectedName, knownShells, showShellDetail]);

  useEffect(() => {
    if (!terminalSessionRequest) return;
    if (terminalSessionRequest.sessionName === null) {
      setSelectedName(null);
      setLiveSessionName(null);
      consumeTerminalSessionRequest(terminalSessionRequest.requestId);
      return;
    }
    const requestedShell = knownShells.find((shell) => shell.name === terminalSessionRequest.sessionName);
    const requestedHerdr = requestedShell ? null : herdrDesktopSessionFromRefKey(terminalSessionRequest.sessionName);
    if (requestedHerdr) {
      openHerdrSession(requestedHerdr);
      consumeTerminalSessionRequest(terminalSessionRequest.requestId);
      return;
    }
    if (!requestedShell) {
      if (loading || creating || error || loadSequence === 0) return;
      // The agent events stream can name a tab before the periodic list refresh has it,
      // so a missing tab gets one fresh list before the request is dropped.
      const refresh = missingRequestRefreshRef.current;
      if (api && refresh?.requestId !== terminalSessionRequest.requestId) {
        missingRequestRefreshRef.current = { requestId: terminalSessionRequest.requestId, afterSequence: loadSequence };
        void syncShellSessions(api).catch((err: unknown) => {
          console.error("[terminals] Refresh for a requested tab failed:", err instanceof Error ? err.name : "unknown");
        });
        return;
      }
      if (!refresh || loadSequence > refresh.afterSequence) {
        consumeTerminalSessionRequest(terminalSessionRequest.requestId);
      }
      return;
    }
    showShellDetail(requestedShell);
    consumeTerminalSessionRequest(terminalSessionRequest.requestId);
  }, [
    api,
    consumeTerminalSessionRequest,
    creating,
    error,
    loading,
    loadSequence,
    knownShells,
    openHerdrSession,
    showShellDetail,
    terminalSessionRequest,
  ]);

  const copyAttachCommand = async (shell: ShellSessionSummary) => {
    try {
      await navigator.clipboard.writeText(attachCommand(shell));
    } catch (err: unknown) {
      console.error("[terminal] Failed to copy shell attach command:", err);
    }
  };

  const startRename = (shell: ShellSessionSummary) => {
    setRenamingName(shell.name);
    setRenameDraft(displayName(shell));
    setRenameError(null);
  };

  const commitRename = async () => {
    if (!api || !renamingName) return;
    const originalName = renamingName;
    const nextName = renameDraft.trim();
    if (!isValidShellDisplayName(nextName)) {
      setRenameError(RENAME_HELP);
      return;
    }
    const renameBusyNames = [originalName, nextName];
    if (!markShellsBusy(renameBusyNames)) return;
    const ok = await rename(api, originalName, nextName);
    clearShellsBusy(renameBusyNames);
    if (!ok) {
      if (renamingNameRef.current === originalName) setRenameError("Could not rename shell");
      return;
    }
    const terminalTabId = useTabs.getState().tabs.find((tab) => (
      tab.kind === "terminal" && tab.sessionName === originalName
    ))?.id;
    if (terminalTabId) renameTab(terminalTabId, nextName);
    if (renamingNameRef.current === originalName) {
      setRenameError(null);
      setRenamingName((current) => (current === originalName ? null : current));
    }
  };

  const confirmDelete = async () => {
    if (!api || !deleteTarget) return;
    const name = deleteTarget.name;
    if (!markShellBusy(name)) return;
    const ok = await deleteSession(api, name);
    clearShellBusy(name);
    setDeleteTarget(null);
    if (!ok) return;
    reconcileShellSessionSnapshot(
      useShellSessions.getState().sessions.filter((session) => session.name !== name),
    );
    if (selectedRef.current === name) {
      setSelectedName(null);
    }
    setOpenedSessionNames((current) => current.filter((openedName) => openedName !== name));
    setLiveSessionName((current) => current === name ? null : current);
  };

  const overviewSelected = selected === null;
  const headerSession = knownShells.find((shell) => shell.name === selected);
  const overview = (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <div data-terminal-overview className="flex w-full max-w-md flex-col">
        {loading && shells.length === 0 ? (
          <div role="status" aria-label="Loading terminal sessions" className="flex flex-1 items-center justify-center gap-2 py-16" style={{ color: "var(--text-secondary)" }}>
            <RefreshCw className="status-pulse" size={16} aria-hidden="true" />
            <span className="text-sm">Loading terminal sessions…</span>
          </div>
        ) : error && shells.length === 0 ? (
          <EmptyState
            icon={<SquareTerminal size={26} />}
            headline="Terminal sessions unavailable"
            description={categoryMessage(error)}
            action={(
              <Button variant="subtle" aria-label="Retry terminal sessions" disabled={!api} onClick={() => api && void syncShellSessions(api)}>
                <RefreshCw size={13} />
                Retry
              </Button>
            )}
          />
        ) : shells.length === 0 ? <ShellListEmpty /> : null}
        {studioTabId ? (
          <div className="mt-4 flex justify-center">
            <Button disabled={!api || creating} onClick={() => void createShell()}>New terminal</Button>
          </div>
        ) : null}
      </div>
    </div>
  );
  if (studioTabId) {
    if (!headerSession) return overview;
    const computer = { name: runtimeSlot === "primary" ? "Main computer" : runtimeSlot, kind: "matrix" as const, connection: api ? "connected" as const : "offline" as const };
    const describe = (name: string) => {
      const shell = knownShells.find((candidate) => candidate.name === name);
      const generation = captureRuntimeGeneration();
      const authGeneration = useConnection.getState().authGeneration;
      const incarnation = shell?.incarnation;
      const onRename = api && incarnation && shell?.status === "active" ? (nextName: string) => {
        const live = useConnection.getState();
        if (live.api !== api || live.authGeneration !== authGeneration || !isCurrentRuntimeGeneration(generation)
          || useShellSessions.getState().sessions.find((entry) => entry.name === name)?.incarnation !== incarnation) return;
        void rename(api, name, nextName);
      } : undefined;
      return {
        ...studioFacts?.presenceOf(name),
        title: studioFacts?.titleOf(name) ?? terminalDisplayName({ tabName: shell?.subtitle, cwd: shell?.cwd, paneId: name }),
        cwd: shell?.cwd, computer, onRename,
      };
    };
    return (
      <StudioTerminalPane sharedChrome tabId={studioTabId} title={describe(headerSession.name).title} computer={computer} describe={describe}
        closeOrigin={{ current: () => selectedRef.current ?? undefined, replace: setSelectedName }}
        onClose={() => closeStudioTab(studioTabId)}>
        <StudioTerminalPanes tabId={studioTabId} sessionName={headerSession.name} active={active} visualScale={visualScale} followAppTheme />
      </StudioTerminalPane>
    );
  }

  return (
    <TerminalSidebarLayout header={(controls) => (<>
      <TerminalSessionHeader shown={controls.shown} sidebarId={controls.sidebarId} buttonRef={controls.collapseButtonRef} onToggle={controls.onToggle}
        disabled={!api} creating={creating} agentStatuses={agentStatuses} checkingAgentStatuses={checkingAgentStatuses}
        onRefreshAgentStatuses={() => void refreshAgentStatuses()} onCreateShell={() => void createShell()}
        onCreateAgent={(option, action) => void createAgentSession(option, action)} />
      <TerminalSessionDetails name={headerSession ? displayName(headerSession) : undefined}
        subtitle={headerSession ? `Started at ${sessionStart(headerSession.createdAt)} · ${runtimeSlot === "primary" ? "main computer" : runtimeSlot}` : undefined}
        status={headerSession ? shellStatusLabel(headerSession) : undefined} controlsRef={setControlsHost}
        actions={<SelectedTerminalSharing session={headerSession} />} />
    </>)} sidebar={(controls) => (
      <TerminalSessionSidebar
        showHeader={false}
        {...controls}
        sessions={listedShells}
        selectedName={selectedName}
        creating={creating}
        disabled={!api}
        agentStatuses={agentStatuses}
        checkingAgentStatuses={checkingAgentStatuses}
        renamingName={renamingName}
        renameDraft={renameDraft}
        renameError={renameError}
        onCreate={() => void createShell()}
        onCreateAgent={(option, action) => void createAgentSession(option, action)}
        onRefreshAgentStatuses={() => void refreshAgentStatuses()}
        onSelect={showShellDetail}
        onRename={startRename}
        onRenameDraft={(value) => {
          setRenameDraft(value);
          setRenameError(null);
        }}
        onCommitRename={() => void commitRename()}
        onCancelRename={() => {
          setRenamingName(null);
          setRenameError(null);
        }}
        onCopyConnectCommand={(shell) => void copyAttachCommand(shell)}
        onPin={(shell, pinned) => {
          if (api) void useShellSessions.getState().patchUiState(api, shell.name, { pinned });
        }}
        deletingName={deleteTarget && isShellBusy(deleteTarget.name) ? deleteTarget.name : null}
        onDelete={setDeleteTarget}
        extra={<DesktopHerdrSessions api={api} selectedName={selectedName} onOpen={openHerdrSession} />}
      />
    )}>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <RetainedPane
          as="section"
          active={active && overviewSelected}
          visible={visible && overviewSelected}
          className="absolute inset-0 flex min-h-0 flex-col overflow-hidden rounded-lg"
          background="var(--bg-surface)"
          style={{ borderRadius: 8 }}
        >
        {overview}
        </RetainedPane>

        {visibleSessionNames.map((sessionName) => {
          const selected = selectedName === sessionName;
          return (
            <RetainedPane
              as="section"
              key={sessionName}
              data-terminal-session={sessionName}
              active={active && selected}
              visible={visible && selected}
              className="absolute inset-0 flex min-h-0 flex-col overflow-hidden rounded-lg"
              background="var(--bg-surface)"
              style={{ borderRadius: 8 }}
            >
            <div data-terminal-detail className="flex min-h-0 flex-1">
              <div
                data-terminal-viewport
                className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
                style={{ background: "var(--bg-surface)" }}
              >
                <TerminalView
                  sessionName={sessionName}
                  controlsHost={selected ? controlsHost : null}
                  active={active && liveSessionName === sessionName}
                  visualScale={visualScale}
                />
              </div>
            </div>
            </RetainedPane>
          );
        })}
      </div>
      </div>

      <Dialog
        open={deleteTarget !== null}
        onClose={() => {
          if (!deleteTarget || !isShellBusy(deleteTarget.name)) setDeleteTarget(null);
        }}
        width={360}
        placement="center"
      >
        <div className="flex flex-col gap-3 p-4">
          <div>
            <h2 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
              Delete {deleteTarget ? displayName(deleteTarget) : "shell"}?
            </h2>
            <p className="mt-1 text-sm" style={{ color: "var(--text-secondary)" }}>
              This terminates the tab process and detaches every viewer. Closing a Matrix view alone never terminates it.
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={!!deleteTarget && isShellBusy(deleteTarget.name)} onClick={() => setDeleteTarget(null)}>Cancel</Button>
            <Button variant="danger" disabled={!deleteTarget || isShellBusy(deleteTarget.name)} onClick={() => void confirmDelete()}>
              {deleteTarget && isShellBusy(deleteTarget.name) ? "Deleting…" : "Delete"}
            </Button>
          </div>
        </div>
      </Dialog>
    </TerminalSidebarLayout>
  );
}

function ShellListEmpty() {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-md border border-dashed px-4 py-8 text-center" style={{ borderColor: "var(--border-subtle)" }}>
      <SquareTerminal size={22} style={{ color: "var(--text-tertiary)" }} />
      <p className="text-sm font-medium" style={{ color: "var(--text-primary)" }}>No shell sessions yet</p>
      <p className="text-xs" style={{ color: "var(--text-secondary)" }}>Start a shell to attach from the {systemTerminalLabel()}.</p>
    </div>
  );
}
