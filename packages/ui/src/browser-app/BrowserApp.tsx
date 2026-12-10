"use client";

import { Cloud, Globe2, Laptop, Monitor, Plus, Server, X } from "lucide-react";
import { BrowserLibraryPane, type BrowserLibrary, type BrowserLibraryTab } from "./BrowserLibrary";
import { BrowserToolbar, iconButton } from "./BrowserToolbar";
import { AnnotateAndExtensionsTools, AnnotationNotice, BrowserExtensionsPanel, type BrowserExtensionsSource } from "./BrowserExtensions";
import { LocalAgentBanner, LocalAgentFrame, type LocalTabAgent } from "./LocalAgentTab";
import type { BrowserRunsClient } from "@matrix-os/client";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { BrowserRunStepsAside } from "../browser-runs/BrowserTabRun";
import { ControlBar, type ControlBarProps } from "../browser-runs/ControlBar";
import { declareBrowserRunWindow } from "../browser-runs/run-navigation";
import { consumeRequestedBrowserUrl, publishBrowserNotice, useRequestedBrowserUrl } from "../browser-runs/run-focus";
import { computerIdentityStore } from "../studio/computers/computer-identity-store";
import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { fileBrowserPath, fileBrowserUrl, normalizeBrowserUrl, type BrowserTab, type BrowserTabMode, type BrowserTabsState } from "@matrix-os/contracts";
import type { FilesProvider } from "../files/files-provider";
import { FileDirectoryView } from "./FileDirectoryView";
import { NetworkPanel, type BrowserNetworkEntry } from "./NetworkPanel";
import { AgentTabBanner } from "./AgentTabBanner";
import { AgentActionsPanel, type AgentTabAction } from "./AgentActionsPanel";
import { ComputerOfflineState, RouteLostState, SignInNeededState } from "./BrowserTabStates";
import type { BrowserAgentTabsClient } from "./agent-tabs-client";
import { useAgentTabs } from "./use-agent-tabs";
import { browserTabTitle, EMPTY_BROWSER_TABS, newBrowserTabId, parseBrowserTabs, reduceBrowserTabs } from "./tab-store";
import { Input } from "../Input";

/** One computer the Browser can open tabs on (B-4). */
export interface BrowserComputer {
  id: string;
  name: string;
  kind: "cloud" | "this_mac" | "ssh";
  status: "online" | "offline" | "connecting";
  /** The computer runs the streamed (KasmVNC Chrome) browser (B-5). */
  streamed: boolean;
}

/** The browser-use run behind an agent tab (Figma 20.3); supplied by the section-84 contract. */
export interface BrowserAgentRun {
  agentName?: string;
  fromComputer?: string;
  actions: readonly AgentTabAction[];
}

export interface BrowserAppPersistence {
  load(): unknown;
  save(state: BrowserTabsState): void;
}

export interface BrowserAppProps {
  computers: readonly BrowserComputer[];
  /** `web`: Web Desktop / Web Canvas, streamed only (PE-1). `electron` adds routed tabs (C2). */
  platform: "web" | "electron";
  /** The streamed browser of one computer. One remote Chrome per computer, shared by its tabs. */
  renderStreamed: (computer: BrowserComputer, active: boolean) => ReactNode;
  /** Electron: a routed or This computer page (a native view in that computer's partition). */
  renderPage?: (tab: BrowserTab, computer: BrowserComputer | undefined, active: boolean) => ReactNode;
  /** C4: a computer's agent-tabs client (stable per computer), so its streamed view shows the Agent banner; null when none. */
  agentTabsFor?: (computer: BrowserComputer) => BrowserAgentTabsClient | null;
  /** 20.3: the browser-use run driving a computer's tab (section 84): who drives it, from where, and its steps. */
  agentRunFor?: (computer: BrowserComputer) => BrowserAgentRun | null;
  /** Section 84.4: the browser run driving a computer's window; its ControlBar and steps replace the fallback above. */
  browserRunFor?: (computer: BrowserComputer) => { run: BrowserRun; client: BrowserRunsClient; onAction?: ControlBarProps["onAction"] } | null;
  /** 20.6 (Electron): a computer's route. A lost route shows its state in place of the page; `since` is when it dropped. */
  routeStatus?: (computer: BrowserComputer) => { state: "connected" | "reconnecting" | "lost"; since?: number } | undefined;
  onRetryRoute?: (computer: BrowserComputer) => void;
  /** 20.6: Wake computer for an offline routing computer; hidden when absent. */
  onWakeComputer?: (computer: BrowserComputer) => void;
  /** 20.6: the page asked for a sign-in in that computer's profile (the host detects it). */
  signInNeeded?: (tab: BrowserTab, computer: BrowserComputer) => boolean;
  onSignIn?: (tab: BrowserTab, computer: BrowserComputer) => void;
  onManageProfile?: (computer: BrowserComputer) => void;
  /** 34.14: extensions in the routing computers' profiles; no Extensions panel without it. */
  extensions?: BrowserExtensionsSource;
  /** 34.14: start annotating this page (B-13); no Annotate without it. */
  onAnnotate?: (tab: BrowserTab, computer: BrowserComputer | undefined) => void;
  /** 34.14: where the last annotation went, shown over the page. */
  annotationNotice?: string | null;
  /** 83.2: a remote agent driving a This computer tab (section 84), with Take over and Stop. */
  localAgentFor?: (tab: BrowserTab) => LocalTabAgent | null;
  onTakeOverLocal?: (tab: BrowserTab) => void;
  onStopLocal?: (tab: BrowserTab) => void;
  persistence?: BrowserAppPersistence;
  /** An address another surface asked to open (chat or help links); each new id opens one tab. */
  navigationRequest?: { id: number; url: string } | null;
  /** The request with this id was opened (or refused as an invalid address). */
  onNavigationHandled?: (id: number) => void;
  /** C3 (Electron): a routed computer's network log and a detached DevTools window for its page. */
  routedTools?: {
    networkLog: (computer: BrowserComputer) => Promise<BrowserNetworkEntry[]>;
    openDevTools: (computer: BrowserComputer, url: string) => void;
  };
  /** C3: the Files API of a computer, for `file://` addresses on it; null or absent when it has none. */
  filesFor?: (computer: BrowserComputer) => FilesProvider | null;
  /** A tab was closed (Electron closes its parked page view at once). */
  onTabClosed?: (tabId: string) => void;
  /** Opens a URL straight away (e.g. a preview port). */
  initialUrl?: string;
  /** 37.2 Bookmarks, History and Downloads; no Library without it. */
  library?: BrowserLibrary;
  active?: boolean;
}

function ComputerIcon({ kind }: { kind: BrowserComputer["kind"] }) {
  if (kind === "this_mac") return <Laptop size={12} aria-hidden="true" />;
  if (kind === "ssh") return <Server size={12} aria-hidden="true" />;
  return <Cloud size={12} aria-hidden="true" />;
}

/** The "via <computer>" chip; streamed tabs say so (B-1, B-5). */
export function ViaChip({ computer, mode, tone }: { computer: BrowserComputer | undefined; mode: BrowserTabMode; tone?: "danger" }) {
  const label = mode === "streamed" ? "streamed" : computer ? `via ${computer.name}` : "via ?";
  const color = tone === "danger" ? "var(--danger-text, #b91c1c)" : "var(--accent, #2563eb)";
  return (
    <span
      data-via-chip={mode}
      data-tone={tone}
      className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium"
      style={{ background: `color-mix(in srgb, ${color} 12%, transparent)`, color }}
    >
      {mode === "streamed" ? <Server size={11} aria-hidden="true" /> : computer ? <ComputerIcon kind={computer.kind} /> : null}
      {label}
    </span>
  );
}

/** B-4: the open-on picker. Offline computers are disabled with a reason; Streamed is an explicit choice. */
export function OpenOnPicker({
  computers,
  platform,
  selectedId,
  onPick,
}: {
  computers: readonly BrowserComputer[];
  platform: BrowserAppProps["platform"];
  selectedId: string | null;
  onPick: (computer: BrowserComputer, mode: BrowserTabMode) => void;
}) {
  return (
    <ul role="listbox" aria-label="Open on" className="w-full max-w-[420px] rounded-xl border p-1" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.1))" }}>
      {computers.map((computer) => {
        const reason = computer.status === "offline"
          ? `${computer.name} is offline`
          : platform === "web" && !computer.streamed
            ? `Streamed browser isn't available on ${computer.name}`
            : null;
        return (
          <li key={computer.id} role="option" aria-selected={selectedId === computer.id} aria-disabled={reason !== null}>
            <button
              type="button"
              disabled={reason !== null}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] hover:bg-[var(--bg-hover,rgba(0,0,0,.05))] disabled:cursor-not-allowed disabled:opacity-50"
              onClick={() => onPick(computer, modeFor(computer, platform))}
            >
              <ComputerIcon kind={computer.kind} />
              <span className="flex-1">{computer.name}</span>
              <span className="text-[12px] opacity-60">{reason ?? (platform === "web" ? "Streamed" : computer.kind === "this_mac" ? "This computer" : "Routed")}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function NewTabPage({ tab, computers, platform, onPick, onSubmitUrl }: {
  tab: BrowserTab;
  computers: readonly BrowserComputer[];
  platform: BrowserAppProps["platform"];
  onPick: (computer: BrowserComputer, mode: BrowserTabMode) => void;
  onSubmitUrl: (url: string) => void;
}) {
  const computer = computers.find((candidate) => candidate.id === tab.computerId);
  const [value, setValue] = useState("");
  return (
    <div data-browser-new-tab className="flex h-full flex-col items-center justify-center gap-4 p-8">
      <Globe2 size={32} aria-hidden="true" className="opacity-40" />
      <p className="text-[15px] font-medium">New tab on {computer?.name ?? "a computer"}</p>
      {platform === "web" ? <p className="text-[13px] opacity-60">On the web, tabs are streamed from the computer's own browser.</p> : null}
      <form
        className="w-full max-w-[420px]"
        onSubmit={(event) => {
          event.preventDefault();
          const filePath = fileBrowserPath(value);
          const url = filePath !== null ? fileBrowserUrl(filePath) : normalizeBrowserUrl(value);
          if (url) onSubmitUrl(url);
        }}
      >
        <Input
          aria-label="Search or enter address"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="Search or enter address"
          className="w-full"
          style={{ height: 36, fontSize: 13 }}
        />
      </form>
      <p className="text-[12px] opacity-60">Open on</p>
      <OpenOnPicker computers={computers} platform={platform} selectedId={tab.computerId} onPick={onPick} />
    </div>
  );
}


/**
 * One Browser app (spec 2787 B-1) for Web Desktop, Web Canvas and Electron
 * Desktop: a tab strip mixing computers with via chips, a URL bar and the
 * new-tab page. On the web every tab is streamed (PE-1).
 */
/** C4: the computer's agent tabs above its streamed view (the broker's phase is shared by its tabs). */
function StreamedAgentBanner({ computer, client, run }: { computer: BrowserComputer; client: BrowserAgentTabsClient | null; run: BrowserAgentRun | null }) {
  const agentTabs = useAgentTabs(client);
  const first = agentTabs.tabs[0];
  if (!first) return null;
  return (
    <AgentTabBanner
      phase={first.phase}
      computerName={computer.name}
      agentName={run?.agentName}
      fromComputer={run?.fromComputer}
      busy={agentTabs.busy}
      onTakeControl={() => agentTabs.takeControl(first.tabId)}
      onHandBack={() => agentTabs.handBack(first.tabId)}
    />
  );
}

function modeFor(computer: BrowserComputer, platform: BrowserAppProps["platform"]): BrowserTabMode {
  if (platform === "web") return "streamed";
  return computer.kind === "this_mac" ? "this_mac" : "routed";
}


export type { BrowserDownload, BrowserLibrary, BrowserLibraryItem } from "./BrowserLibrary";
export type { BrowserExtension, BrowserExtensionsSource } from "./BrowserExtensions";

/** Why an Open in Browser page didn't open (ui-review), naming the computer as Studio does (identity store). */
function droppedPageNotice(computer: BrowserComputer | undefined): string {
  if (!computer) return "That computer isn't available, so the page didn't open.";
  const name = computerIdentityStore.nameOf(computer.id, computer.name);
  return computer.status === "offline"
    ? `${name} is offline, so the page didn't open.`
    : `${name} can't stream pages to the web, so the page didn't open.`;
}

export function BrowserApp({ computers, platform, renderStreamed, renderPage, agentTabsFor, agentRunFor, browserRunFor, routeStatus, onRetryRoute, onWakeComputer, signInNeeded, onSignIn, onManageProfile, extensions, onAnnotate, annotationNotice, localAgentFor, onTakeOverLocal, onStopLocal, persistence, filesFor, routedTools, onTabClosed, navigationRequest, onNavigationHandled, initialUrl, library, active = true }: BrowserAppProps) {
  const [libraryTab, setLibraryTab] = useState<BrowserLibraryTab | null>(null);
  const [extensionsOpen, setExtensionsOpen] = useState(false);
  // Section 84: while this Browser follows agent runs it is the window Take control opens (the run named by
  // focusBrowserRun), so hosts may offer Take control; the declaration is released on unmount.
  const followsRuns = Boolean(browserRunFor);
  useEffect(() => (followsRuns ? declareBrowserRunWindow() : undefined), [followsRuns]);
  const [state, dispatch] = useReducer(reduceBrowserTabs, undefined, () => persistence ? parseBrowserTabs(persistence.load()) : EMPTY_BROWSER_TABS);
  const opened = useRef(false);
  const defaultComputer = computers.find((computer) => computer.id === state.lastComputerId && computer.status !== "offline")
    ?? computers.find((computer) => computer.status !== "offline" && (platform !== "web" || computer.streamed))
    ?? computers[0];

  useEffect(() => {
    persistence?.save(state);
  }, [persistence, state]);

  useEffect(() => {
    if (opened.current || !defaultComputer) return;
    opened.current = true;
    if (initialUrl || (state.tabs.length === 0 && !navigationRequest)) {
      const url = initialUrl ? normalizeBrowserUrl(initialUrl) ?? "" : "";
      dispatch({ kind: "open", tabId: newBrowserTabId(), computerId: defaultComputer.id, mode: modeFor(defaultComputer, platform), url });
    }
  }, [defaultComputer, initialUrl, platform, state.tabs.length]);

  const handledNavigation = useRef<number | null>(null);
  /** The streamed tab whose "Change computer" picker is open. */
  const [pickerOpen, setPickerOpen] = useState<string | null>(null);
  useEffect(() => {
    if (!navigationRequest || handledNavigation.current === navigationRequest.id || !defaultComputer) return;
    handledNavigation.current = navigationRequest.id;
    const url = normalizeBrowserUrl(navigationRequest.url);
    if (url) dispatch({ kind: "open", tabId: newBrowserTabId(), computerId: defaultComputer.id, mode: modeFor(defaultComputer, platform), url });
    onNavigationHandled?.(navigationRequest.id);
  }, [defaultComputer, navigationRequest, onNavigationHandled, platform]);

  // Section 84 (84.6): "Open in Browser" publishes a validated http/https URL request because Studio tab
  // params cannot carry URLs; consume it once and open a tab on the matching computer (never fall back when offline/missing).
  const requestedUrl = useRequestedBrowserUrl();
  useEffect(() => {
    if (!requestedUrl) return;
    const targetComputer = computers.find(
      (candidate) => candidate.id === requestedUrl.computerId && candidate.status !== "offline" && (platform !== "web" || candidate.streamed),
    );
    if (!targetComputer) {
      if (computers.length === 0) return;
      consumeRequestedBrowserUrl(requestedUrl.seq);
      publishBrowserNotice(droppedPageNotice(computers.find((candidate) => candidate.id === requestedUrl.computerId)));
      return;
    }
    const url = normalizeBrowserUrl(requestedUrl.url);
    consumeRequestedBrowserUrl(requestedUrl.seq);
    if (url) dispatch({ kind: "open", tabId: newBrowserTabId(), computerId: targetComputer.id, mode: modeFor(targetComputer, platform), url });
  }, [computers, platform, requestedUrl]);

  const tab = state.tabs.find((candidate) => candidate.tabId === state.activeTabId) ?? null;
  const computer = tab ? computers.find((candidate) => candidate.id === tab.computerId) : undefined;
  const browserRun = tab?.mode === "streamed" && computer && browserRunFor ? browserRunFor(computer) : null;
  const agentRun = !browserRun && tab?.mode === "streamed" && computer && agentRunFor ? agentRunFor(computer) : null;
  const localAgent = tab?.mode === "this_mac" && tab.url && localAgentFor ? localAgentFor(tab) : null;
  // 20.6: what stands in for a routed page (lost route, then a sign-in wall); null shows the page.
  const route = tab?.mode === "routed" && computer && computer.status !== "offline" ? routeStatus?.(computer) : undefined;
  const thisMac = computers.find((entry) => entry.kind === "this_mac" && entry.status !== "offline");
  const blocker = !tab?.url || !computer || computer.status === "offline" ? null
    : route?.state === "lost" ? "route-lost"
    : signInNeeded?.(tab, computer) && onSignIn ? "sign-in"
    : null;
  const [offlinePickerFor, setOfflinePickerFor] = useState<string | null>(null);
  // A `file://` address is shown from the computer's Files API, never handed to the page view or the stream.
  const filePath = tab?.url ? fileBrowserPath(tab.url) : null;
  const showsFile = filePath !== null;
  const [networkOpen, setNetworkOpen] = useState(false);
  const toolsFor = tab && computer && routedTools && tab.mode === "routed" && tab.url && !showsFile ? computer : null;
  const loadNetwork = useCallback(
    () => toolsFor && routedTools ? routedTools.networkLog(toolsFor) : Promise.resolve([]),
    [routedTools, toolsFor],
  );
  const closeTab = (tabId: string) => {
    dispatch({ kind: "close", tabId });
    onTabClosed?.(tabId);
  };
  const openTab = () => {
    if (!defaultComputer) return;
    dispatch({ kind: "open", tabId: newBrowserTabId(), computerId: defaultComputer.id, mode: modeFor(defaultComputer, platform), url: "" });
  };
  const streamedComputers = new Set(state.tabs.filter((candidate) => candidate.mode === "streamed").map((candidate) => candidate.computerId));

  return (
    <section
      aria-label="Browser"
      data-browser-app={platform}
      className="flex h-full min-h-0 w-full flex-col text-[13px]"
      style={{ background: "var(--bg-surface, var(--background, #fff))", color: "var(--text-primary, var(--foreground, #111))" }}
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === "t") { event.preventDefault(); openTab(); }
        else if ((event.metaKey || event.ctrlKey) && event.key === "w" && tab) { event.preventDefault(); closeTab(tab.tabId); }
      }}
    >
      <div role="tablist" aria-label="Browser tabs" className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b px-2" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
        {state.tabs.map((candidate) => {
          const tabComputer = computers.find((entry) => entry.id === candidate.computerId);
          const selected = candidate.tabId === state.activeTabId;
          return (
            <div key={candidate.tabId} className="flex shrink-0 items-center rounded-md" style={{ background: selected ? "var(--bg-selected, rgba(0,0,0,.07))" : undefined }}>
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                className="flex max-w-[220px] items-center gap-1.5 px-2 py-1"
                onClick={() => dispatch({ kind: "activate", tabId: candidate.tabId })}
              >
                <Globe2 size={13} aria-hidden="true" className="opacity-60" />
                <span className="truncate">{browserTabTitle(candidate)}</span>
                <ViaChip computer={tabComputer} mode={candidate.mode}
                  tone={candidate.mode === "routed" && tabComputer && routeStatus?.(tabComputer)?.state === "lost" ? "danger" : undefined} />
              </button>
              <button type="button" aria-label={`Close ${browserTabTitle(candidate)}`} className={iconButton} onClick={() => closeTab(candidate.tabId)}>
                <X size={12} />
              </button>
            </div>
          );
        })}
        <button type="button" aria-label="New tab" className={iconButton} onClick={openTab}><Plus size={14} /></button>
      </div>
      {tab ? (
        <BrowserToolbar
          tab={tab}
          via={<ViaChip computer={computer} mode={tab.mode} />}
          onNavigate={(url) => dispatch({ kind: "navigate", tabId: tab.tabId, url })}
          network={toolsFor ? { open: networkOpen, onToggle: () => setNetworkOpen((open) => !open) } : undefined}
          library={library ? {
            open: libraryTab !== null,
            onOpen: setLibraryTab,
            onToggle: () => setLibraryTab((open) => open === null ? "bookmarks" : null),
          } : undefined}
          extras={(
            <AnnotateAndExtensionsTools
              onAnnotate={onAnnotate ? () => onAnnotate(tab, computer) : undefined}
              extensionsOpen={extensionsOpen}
              onToggleExtensions={extensions ? () => setExtensionsOpen((open) => !open) : undefined}
            />
          )}
        />
      ) : null}
      {tab?.mode === "streamed" && platform === "web" ? (
        <div role="note" className="flex shrink-0 items-center gap-2 px-3 py-1.5 text-[12px]" style={{ background: "color-mix(in srgb, var(--accent, #2563eb) 8%, transparent)", color: "var(--accent, #2563eb)" }}>
          <Monitor size={13} aria-hidden="true" />
          <span className="min-w-0 flex-1">On the web, this browser is streamed from {computer?.name ?? "your computer"}. Routed tabs (via a computer) need Electron Desktop.</span>
          {computers.filter((entry) => entry.id !== tab.computerId && entry.streamed && entry.status !== "offline").length > 0 ? (
            <button type="button" aria-expanded={pickerOpen === tab.tabId} className="shrink-0 rounded px-1.5 font-medium underline-offset-2 hover:underline" onClick={() => setPickerOpen((open) => open === tab.tabId ? null : tab.tabId)}>
              Change computer
            </button>
          ) : null}
        </div>
      ) : null}
      {tab?.mode === "streamed" && platform === "web" && pickerOpen === tab.tabId ? (
        <div className="shrink-0 border-b px-3 py-2" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
          <OpenOnPicker computers={computers} platform={platform} selectedId={tab.computerId} onPick={(next, mode) => { setPickerOpen(null); dispatch({ kind: "move", tabId: tab.tabId, computerId: next.id, mode }); }} />
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
      {library && libraryTab ? (
        <BrowserLibraryPane
          library={library}
          tab={libraryTab}
          onTabChange={setLibraryTab}
          computerName={(id) => computers.find((entry) => entry.id === id)?.name ?? "another computer"}
          onOpenItem={(item) => {
            const through = computers.find((entry) => entry.id === item.computerId);
            if (!tab) {
              if (through) dispatch({ kind: "open", tabId: newBrowserTabId(), computerId: through.id, mode: modeFor(through, platform), url: item.url });
              return;
            }
            if (through && through.id !== tab.computerId) dispatch({ kind: "move", tabId: tab.tabId, computerId: through.id, mode: modeFor(through, platform) });
            dispatch({ kind: "navigate", tabId: tab.tabId, url: item.url });
          }}
        />
      ) : null}
      {tab && localAgent ? (
        <LocalAgentBanner agent={localAgent}
          onTakeOver={onTakeOverLocal ? () => onTakeOverLocal(tab) : undefined}
          onStop={onStopLocal ? () => onStopLocal(tab) : undefined} />
      ) : null}
      {browserRun ? <ControlBar run={browserRun.run} wide onAction={browserRun.onAction} /> : null}
      {!browserRun && tab?.mode === "streamed" && computer?.streamed && agentTabsFor ? (
        <StreamedAgentBanner key={computer.id} computer={computer} client={agentTabsFor(computer)} run={agentRun} />
      ) : null}
      <div className="relative min-h-0 flex-1">
        {tab && annotationNotice ? <AnnotationNotice text={annotationNotice} /> : null}
        {tab === null ? (
          <div className="flex h-full items-center justify-center"><button type="button" className="rounded-md border px-3 py-1" onClick={openTab}>Open a tab</button></div>
        ) : null}
        {tab && !tab.url && tab.mode !== "streamed" ? (
          <NewTabPage
            tab={tab}
            computers={computers}
            platform={platform}
            onPick={(next, mode) => dispatch({ kind: "move", tabId: tab.tabId, computerId: next.id, mode })}
            onSubmitUrl={(url) => dispatch({ kind: "navigate", tabId: tab.tabId, url })}
          />
        ) : null}
        {tab && showsFile ? (
          <div className="absolute inset-0 z-10" style={{ background: "var(--bg-surface, #fff)" }}>
            {computer?.kind === "this_mac" ? (
              <div role="status" className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center" data-browser-file-view="this-mac">
                <p className="text-[14px] font-medium">file:// works on your Matrix computers</p>
                <p className="max-w-[380px] text-[13px] opacity-60">Choose a computer in Open on to browse its files here. Files on This computer open in Files.</p>
              </div>
            ) : (
              <FileDirectoryView
                key={`${tab.computerId}:${filePath}`}
                provider={computer ? filesFor?.(computer) ?? null : null}
                path={filePath!}
                computerName={computer?.name ?? "this computer"}
                onNavigate={(next) => dispatch({ kind: "navigate", tabId: tab.tabId, url: fileBrowserUrl(next) })}
              />
            )}
          </div>
        ) : null}
        {tab && tab.url && !showsFile && tab.mode !== "streamed" && computer && computer.status !== "offline" && renderPage && !blocker ? (
          <div key={`${tab.tabId}:${tab.computerId}:${tab.url}`} className="absolute inset-0" data-routed-page={tab.mode} data-agent-driven={localAgent?.agentName}>
            {renderPage(tab, computer, active)}
            {localAgent ? <LocalAgentFrame agent={localAgent} /> : null}
          </div>
        ) : null}
        {tab && computer && blocker === "route-lost" ? (
          <RouteLostState
            computerName={computer.name}
            since={route?.since}
            onRetry={onRetryRoute ? () => onRetryRoute(computer) : undefined}
            onOpenViaMac={thisMac ? () => dispatch({ kind: "move", tabId: tab.tabId, computerId: thisMac.id, mode: "this_mac" }) : undefined}
          />
        ) : null}
        {tab && computer && blocker === "sign-in" && onSignIn ? (
          <SignInNeededState
            computerName={computer.name}
            onSignIn={() => onSignIn(tab, computer)}
            onManageProfile={onManageProfile ? () => onManageProfile(computer) : undefined}
          />
        ) : null}
        {tab && tab.url && tab.mode !== "streamed" && computer?.status === "offline" ? (
          <ComputerOfflineState
            computerName={computer.name}
            onWake={onWakeComputer ? () => onWakeComputer(computer) : undefined}
            onOpenVia={() => setOfflinePickerFor((open) => open === tab.tabId ? null : tab.tabId)}
          >
            {offlinePickerFor === tab.tabId ? (
              <OpenOnPicker computers={computers} platform={platform} selectedId={tab.computerId} onPick={(next, mode) => { setOfflinePickerFor(null); dispatch({ kind: "move", tabId: tab.tabId, computerId: next.id, mode }); }} />
            ) : null}
          </ComputerOfflineState>
        ) : null}
        {tab && tab.url && tab.mode !== "streamed" && !computer ? (
          <div role="status" className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
            <p className="text-[14px] font-medium">This computer isn't connected</p>
            <OpenOnPicker computers={computers} platform={platform} selectedId={tab.computerId} onPick={(next, mode) => dispatch({ kind: "move", tabId: tab.tabId, computerId: next.id, mode })} />
          </div>
        ) : null}
        {tab && tab.mode === "streamed" && (!computer || computer.status === "offline" || !computer.streamed) ? (
          <div role="status" className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
            <p className="text-[14px] font-medium">{!computer ? "This computer isn't connected" : computer.status === "offline" ? `${computer.name} is offline` : `Streamed browser isn't available on ${computer.name}`}</p>
            <OpenOnPicker computers={computers} platform={platform} selectedId={tab.computerId} onPick={(next, mode) => dispatch({ kind: "move", tabId: tab.tabId, computerId: next.id, mode })} />
          </div>
        ) : null}
        {/* One streamed view per computer stays mounted while any of its tabs exists, so switching tabs never reconnects. */}
        {computers.filter((entry) => streamedComputers.has(entry.id) && entry.streamed && entry.status !== "offline").map((entry) => {
          const visible = tab?.mode === "streamed" && tab.computerId === entry.id;
          return (
            <div key={entry.id} className="absolute inset-0" hidden={!visible} data-streamed-computer={entry.id}>
              {renderStreamed(entry, active && visible)}
            </div>
          );
        })}
      </div>
      {agentRun ? <AgentActionsPanel actions={agentRun.actions} /> : null}
      {browserRun ? <BrowserRunStepsAside client={browserRun.client} run={browserRun.run} /> : null}
      {extensions && extensionsOpen ? <BrowserExtensionsPanel source={extensions} /> : null}
      </div>
      {toolsFor && networkOpen && routedTools && tab ? (
        <NetworkPanel load={loadNetwork} viaName={toolsFor.name} onOpenDevTools={() => routedTools.openDevTools(toolsFor, tab.url)} />
      ) : null}
    </section>
  );
}
