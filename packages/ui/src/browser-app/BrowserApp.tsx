"use client";

import { Activity, ArrowLeft, ArrowRight, Cloud, Globe2, Laptop, Monitor, Plus, RotateCw, Server, X } from "lucide-react";
import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { fileBrowserPath, fileBrowserUrl, normalizeBrowserUrl, type BrowserTab, type BrowserTabMode, type BrowserTabsState } from "@matrix-os/contracts";
import type { FilesProvider } from "../files/files-provider";
import { FileDirectoryView } from "./FileDirectoryView";
import { NetworkPanel, type BrowserNetworkEntry } from "./NetworkPanel";
import { AgentTabBanner } from "./AgentTabBanner";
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
  /**
   * Electron: a routed or This Mac page (a native view in that computer's partition).
   * `reload` counts this tab's Reload clicks: a new value asks the page to reload in place.
   */
  renderPage?: (tab: BrowserTab, computer: BrowserComputer | undefined, active: boolean, reload: number) => ReactNode;
  /** C4: a computer's agent-tabs client (stable per computer), so its streamed view shows the Agent banner; null when none. */
  agentTabsFor?: (computer: BrowserComputer) => BrowserAgentTabsClient | null;
  /** Electron: the state of a computer's route, so a routed tab can say it lost its route. */
  routeState?: (computer: BrowserComputer) => "connected" | "reconnecting" | "lost" | undefined;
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
  /** A tab left the set: closed, pushed out by the tab cap, or merged (Electron closes its parked page view at once). */
  onTabClosed?: (tabId: string) => void;
  /** Opens a URL straight away (e.g. a preview port). */
  initialUrl?: string;
  active?: boolean;
}

function ComputerIcon({ kind }: { kind: BrowserComputer["kind"] }) {
  if (kind === "this_mac") return <Laptop size={12} aria-hidden="true" />;
  if (kind === "ssh") return <Server size={12} aria-hidden="true" />;
  return <Cloud size={12} aria-hidden="true" />;
}

/** The "via <computer>" chip; streamed tabs say so (B-1, B-5). */
export function ViaChip({ computer, mode }: { computer: BrowserComputer | undefined; mode: BrowserTabMode }) {
  const label = mode === "streamed" ? "streamed" : computer ? `via ${computer.name}` : "via ?";
  return (
    <span
      data-via-chip={mode}
      className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium"
      style={{ background: "color-mix(in srgb, var(--accent, #2563eb) 12%, transparent)", color: "var(--accent, #2563eb)" }}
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
              <span className="text-[12px] opacity-60">{reason ?? (platform === "web" ? "Streamed" : computer.kind === "this_mac" ? "This Mac" : "Routed")}</span>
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

const iconButton = "rounded p-1 hover:bg-[var(--bg-hover,rgba(0,0,0,.06))] disabled:opacity-30";

/**
 * One Browser app (spec 2787 B-1) for Web Desktop, Web Canvas and Electron
 * Desktop: a tab strip mixing computers with via chips, a URL bar and the
 * new-tab page. On the web every tab is streamed (PE-1).
 */
/** C4: the computer's agent tabs above its streamed view (the broker's phase is shared by its tabs). */
function StreamedAgentBanner({ computer, client }: { computer: BrowserComputer; client: BrowserAgentTabsClient | null }) {
  const agentTabs = useAgentTabs(client);
  const first = agentTabs.tabs[0];
  if (!first) return null;
  return (
    <AgentTabBanner
      phase={first.phase}
      computerName={computer.name}
      busy={agentTabs.busy}
      onTakeControl={() => agentTabs.takeControl(first.tabId)}
      onHandBack={() => agentTabs.handBack(first.tabId)}
    />
  );
}

/** A routed tab whose route dropped: it never falls back to another network on its own; the user chooses. */
function RouteLostBar({ computer, state, thisMac, onRetry, onOpenOn }: {
  computer: BrowserComputer;
  state: "reconnecting" | "lost";
  thisMac: BrowserComputer | undefined;
  onRetry: () => void;
  onOpenOn: (mac: BrowserComputer) => void;
}) {
  return (
    <div role="alert" className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-[12px]" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))", background: "var(--bg-hover, rgba(0,0,0,.04))" }}>
      <span className="min-w-0 flex-1 truncate">
        {state === "lost" ? `The route to ${computer.name} was lost.` : `Reconnecting to ${computer.name}…`}
      </span>
      {state === "lost" ? <button type="button" className="rounded border px-2 py-0.5" onClick={onRetry}>Retry</button> : null}
      {thisMac ? <button type="button" className="rounded border px-2 py-0.5" onClick={() => onOpenOn(thisMac)}>Open via This Mac</button> : null}
    </div>
  );
}

function modeFor(computer: BrowserComputer, platform: BrowserAppProps["platform"]): BrowserTabMode {
  if (platform === "web") return "streamed";
  return computer.kind === "this_mac" ? "this_mac" : "routed";
}

function AddressBar({ tab, onNavigate }: { tab: BrowserTab; onNavigate: (url: string) => void }) {
  const [draft, setDraft] = useState<{ tabId: string; url: string; value: string } | null>(null);
  const value = draft && draft.tabId === tab.tabId && draft.url === tab.url ? draft.value : tab.url;
  return (
    <form
      className="min-w-0 flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        const filePath = fileBrowserPath(value);
        const url = filePath !== null ? fileBrowserUrl(filePath) : normalizeBrowserUrl(value);
        if (url) { setDraft(null); onNavigate(url); }
      }}
    >
      <Input
        aria-label="Address"
        data-browser-url
        value={value}
        placeholder="Search or enter address"
        onChange={(event) => setDraft({ tabId: tab.tabId, url: tab.url, value: event.target.value })}
        className="w-full"
        style={{ height: 28, padding: "0 8px", fontSize: 13, background: "transparent", border: "none" }}
      />
    </form>
  );
}

export function BrowserApp({ computers, platform, renderStreamed, renderPage, routeState, agentTabsFor, persistence, filesFor, routedTools, onTabClosed, navigationRequest, onNavigationHandled, initialUrl, active = true }: BrowserAppProps) {
  const [state, dispatch] = useReducer(reduceBrowserTabs, undefined, () => persistence ? parseBrowserTabs(persistence.load()) : EMPTY_BROWSER_TABS);
  /** Reload clicks per tab id (bounded by the tab cap; closed tabs' entries are harmless and few). */
  const [reloads, setReloads] = useState<Record<string, number>>({});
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

  const tab = state.tabs.find((candidate) => candidate.tabId === state.activeTabId) ?? null;
  const computer = tab ? computers.find((candidate) => candidate.id === tab.computerId) : undefined;
  // A `file://` address is shown from the computer's Files API, never handed to the page view or the stream.
  const filePath = tab?.url ? fileBrowserPath(tab.url) : null;
  const showsFile = filePath !== null;
  const [networkOpen, setNetworkOpen] = useState(false);
  const toolsFor = tab && computer && routedTools && tab.mode === "routed" && tab.url && !showsFile ? computer : null;
  const loadNetwork = useCallback(
    () => toolsFor && routedTools ? routedTools.networkLog(toolsFor) : Promise.resolve([]),
    [routedTools, toolsFor],
  );
  const closeTab = (tabId: string) => dispatch({ kind: "close", tabId });
  // Every tab that leaves the set (closed, pushed out by the tab cap, merged into a streamed tab)
  // is reported once, so the host releases its parked page and the route it holds.
  const knownTabs = useRef<Set<string>>(new Set(state.tabs.map((candidate) => candidate.tabId)));
  useEffect(() => {
    const current = new Set(state.tabs.map((candidate) => candidate.tabId));
    for (const tabId of knownTabs.current) if (!current.has(tabId)) onTabClosed?.(tabId);
    knownTabs.current = current;
  }, [onTabClosed, state.tabs]);
  const openTab = () => {
    if (!defaultComputer) return;
    dispatch({ kind: "open", tabId: newBrowserTabId(), computerId: defaultComputer.id, mode: modeFor(defaultComputer, platform), url: "" });
  };
  const streamedComputers = new Set(state.tabs.filter((candidate) => candidate.mode === "streamed").map((candidate) => candidate.computerId));
  const shownRoute = computer && routeState ? routeState(computer) : undefined;
  const droppedRoute = shownRoute === "reconnecting" || shownRoute === "lost" ? shownRoute : null;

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
                <ViaChip computer={tabComputer} mode={candidate.mode} />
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
        <div className="flex h-9 shrink-0 items-center gap-1 border-b px-2" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
          <button type="button" aria-label="Back" className={iconButton} disabled><ArrowLeft size={14} /></button>
          <button type="button" aria-label="Forward" className={iconButton} disabled><ArrowRight size={14} /></button>
          <button
            type="button"
            aria-label="Reload"
            className={iconButton}
            disabled={tab.mode === "streamed" || !renderPage || !tab.url}
            onClick={() => setReloads((current) => ({ ...current, [tab.tabId]: (current[tab.tabId] ?? 0) + 1 }))}
          ><RotateCw size={14} /></button>
          <div className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-2" style={{ background: "var(--bg-hover, rgba(0,0,0,.04))" }}>
            {tab.mode === "streamed" ? (
              <span className="min-w-0 flex-1 truncate opacity-70" data-browser-url>
                {tab.url || "Type the address in the streamed browser below"}
              </span>
            ) : (
              <AddressBar tab={tab} onNavigate={(url) => dispatch({ kind: "navigate", tabId: tab.tabId, url })} />
            )}
            <ViaChip computer={computer} mode={tab.mode} />
          </div>
          {toolsFor ? (
            <button type="button" aria-pressed={networkOpen} className={iconButton} aria-label="Network" onClick={() => setNetworkOpen((open) => !open)}><Activity size={14} /></button>
          ) : null}
        </div>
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
      {/* In the layout flow, not over the page: Electron's native page view would cover an overlay. */}
      {tab?.mode === "routed" && computer && droppedRoute ? (
        <RouteLostBar
          computer={computer}
          state={droppedRoute}
          thisMac={computers.find((candidate) => candidate.kind === "this_mac" && candidate.status !== "offline")}
          onRetry={() => setReloads((current) => ({ ...current, [tab.tabId]: (current[tab.tabId] ?? 0) + 1 }))}
          onOpenOn={(mac) => dispatch({ kind: "move", tabId: tab.tabId, computerId: mac.id, mode: "this_mac" })}
        />
      ) : null}
      {tab?.mode === "streamed" && computer?.streamed && agentTabsFor ? (
        <StreamedAgentBanner key={computer.id} computer={computer} client={agentTabsFor(computer)} />
      ) : null}
      <div className="relative min-h-0 flex-1">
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
                <p className="max-w-[380px] text-[13px] opacity-60">Choose a computer in Open on to browse its files here. Files on This Mac open in Files.</p>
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
        {tab && tab.url && !showsFile && tab.mode !== "streamed" && computer && computer.status !== "offline" && renderPage ? (
          <div key={`${tab.tabId}:${tab.computerId}:${tab.url}`} className="absolute inset-0" data-routed-page={tab.mode}>
            {renderPage(tab, computer, active, reloads[tab.tabId] ?? 0)}
          </div>
        ) : null}
        {tab && tab.url && tab.mode !== "streamed" && (!computer || computer.status === "offline") ? (
          <div role="status" className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
            <p className="text-[14px] font-medium">{computer ? `${computer.name} is offline` : "This computer isn't connected"}</p>
            <p className="max-w-[380px] text-[13px] opacity-60">Matrix never sends this tab through another network on its own.</p>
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
      {toolsFor && networkOpen && routedTools && tab ? (
        <NetworkPanel load={loadNetwork} viaName={toolsFor.name} onOpenDevTools={() => routedTools.openDevTools(toolsFor, tab.url)} />
      ) : null}
    </section>
  );
}
