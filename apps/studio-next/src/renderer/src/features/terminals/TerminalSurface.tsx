import { Laptop, Monitor, RefreshCw, Server, WifiOff } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useClient } from "@/platform/client";
import type { SurfaceProps } from "@/platform/feature";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { AgentMark, Button, ErrorBanner, Icon, MachineChip, PaneHeader, Spinner, type MachineState } from "@matrix-os/studio-ui";
import { closePane, layoutOf, paneActions, preferredComputer, renamePane, splitPane, startTerminal, syncTab, update } from "./actions";
import { releaseAttachment, requestAttachment } from "./attach-budget";
import { useFollowComputers } from "./follow";
import { FindBar } from "./FindBar";
import { hintKeys } from "./hints";
import { FIXTURE_FACTS, FIXTURE_SCREENS, fixtureLayout } from "./fixtures";
import { TERMINAL_KEYS } from "./keymap";
import { dividers, leafRects, leaves, moveLeaf, nearestEdge, setSizes, type Direction, type DividerSpec, type PaneLayout, type PaneLeaf, type Rect } from "./layout";
import { agentOf, displayPath, factsKey, statusOf, type TerminalFacts } from "./model";
import { PaneMenu } from "./PaneMenu";
import { useTerminals } from "./store";
import { XtermView } from "./XtermView";
import { clockTime, retryPanes, useLinks, type PaneLinkState } from "./links";

/**
 * A terminal tab (Figma 3b.1 `3035:1000` / 4.1 Dark `3064:22782`): panes on the sunken
 * surface with 8px gaps, each with its header (status, harness, name, folder, computer,
 * split / zoom / close), the focused one outlined; the hints row underneath.
 */
export function TerminalSurface({ tab, active }: SurfaceProps) {
  const fixture = Boolean(tab.params.fixture);
  const layout = useTerminals((state) => state.layouts[tab.id]);
  const renaming = useTerminals((state) => state.renaming);
  const findOpen = useTerminals((state) => state.findTab === tab.id);
  const recent = useTerminals((state) => state.recent);
  useFollowComputers();

  // Create the layout on first show (fixture: the 3b.1 split). A tab opened without a
  // terminal (another feature's "open a terminal on X") starts one there.
  const client = useClient();
  const [starting, setStarting] = useState<"idle" | "busy" | "failed">("idle");
  useEffect(() => {
    if (useTerminals.getState().layouts[tab.id]) return;
    if (fixture) { useTerminals.getState().setLayout(tab.id, fixtureLayout(tab.id)); return; }
    if (layoutOf(tab) || starting !== "idle") return;
    setStarting("busy");
    const ctx = shellContext(client);
    startTerminal(client, tab.computer ?? preferredComputer(ctx, null))
      .then((target) => {
        useWorkspace.getState().updateTab(tab.id, { computer: target.computer, params: { ...tab.params, workspaceId: target.workspaceId, tabId: target.tabId } });
        setStarting("idle");
      })
      .catch((error: unknown) => {
        console.warn("[studio] terminal start failed", error instanceof Error ? error.message : "unknown");
        setStarting("failed");
      });
  }, [tab, fixture, client, starting]);

  useEffect(() => {
    if (active) useTerminals.getState().touch(tab.id);
  }, [active, tab.id]);

  // Title and badge follow the focused pane.
  const facts = useTerminals((state) => state.facts);
  useEffect(() => { syncTab(tab.id); }, [facts, layout, tab.id]);

  if (!layout) {
    return (
      <div className="flex flex-1 items-center justify-center bg-surface-sunken">
        {starting === "failed" ? <ErrorBanner message="Couldn't start a terminal here." action={<Button size="sm" variant="outline" onClick={() => setStarting("idle")}>Try again</Button>} /> : null}
      </div>
    );
  }
  const all = leaves(layout.root);
  const priority = active ? 2 : recent.includes(tab.id) ? 1 : 0;
  const focused = all.find((leaf) => leaf.id === layout.focused) ?? all[0]!;
  const focusedName = fixture ? FIXTURE_FACTS[focused.target.tabId]?.name : facts[factsKey(focused.target.computer, focused.target.workspaceId, focused.target.tabId)]?.name;
  const visible = layout.zoomed ? all.find((leaf) => leaf.id === layout.zoomed) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface-sunken">
      <ConnectionBanner paneIds={all.map((leaf) => leaf.id)} fixture={fixture} />
      <div className="flex min-h-0 flex-1 flex-col px-2 pt-2">
        <div className="relative flex min-h-0 flex-1">
          {/* Every leaf stays mounted (its xterm keeps its screen); zoom only hides the others. */}
          <PaneCanvas layout={layout} tabId={tab.id} active={active} priority={priority} fixture={fixture} renaming={renaming} findOpen={findOpen && active} />
        </div>
        <Hints panes={all.length} name={focusedName ?? ""} zoomed={Boolean(visible)} />
      </div>
    </div>
  );
}

/** DESIGN FIXTURE: `?fixture=figma&link=reconnecting|offline` puts the first pane in 3f.3 / 3f.4. */
function fixtureLink(paneId: string, first: boolean): PaneLinkState | undefined {
  if (!first) return undefined;
  const link = new URLSearchParams(location.search).get("link");
  if (link !== "reconnecting" && link !== "offline") return undefined;
  const at = new Date();
  at.setHours(14, 2, 0, 0);
  return { link, computer: "primary", lastAt: at.getTime() };
}

/** The link of one pane: live state, or the capture fixture. */
function usePaneLink(paneId: string, fixture: boolean, first: boolean): PaneLinkState | undefined {
  const live = useLinks((state) => state.panes[paneId]);
  return fixture ? fixtureLink(paneId, first) : live;
}

/**
 * Figma 3f.3 `3046:9957`: under the tab bar while a pane of this tab is getting its computer back.
 * Sessions keep running there; the pane keeps its screen and retries by itself.
 */
function ConnectionBanner({ paneIds, fixture }: { paneIds: readonly string[]; fixture: boolean }) {
  const { computers } = useComputers();
  const links = useLinks((state) => state.panes);
  const waiting = paneIds
    .map((id, index) => ({ id, state: fixture ? fixtureLink(id, index === 0) : links[id] }))
    .filter((entry): entry is { id: string; state: PaneLinkState } => entry.state?.link === "reconnecting");
  const first = waiting[0];
  if (!first) return null;
  const computer = computers.find((candidate) => candidate.slot === first.state.computer);
  const label = computer?.label ?? (first.state.computer === "primary" ? "Main computer" : first.state.computer);
  const last = waiting.reduce<number | null>((latest, entry) => (entry.state.lastAt !== null && (latest === null || entry.state.lastAt > latest) ? entry.state.lastAt : latest), null);
  return (
    <div role="status" className="flex h-9 shrink-0 items-center gap-2.5 bg-tint-working pr-2 pl-3.5">
      <Spinner size={14} />
      <span className="type-small min-w-0 flex-1 truncate text-tint-text-working">Reconnecting to {label} · sessions running.</span>
      {last !== null ? <span className="type-caption shrink-0 whitespace-nowrap text-text-faint">Last update {clockTime(last)}</span> : null}
      <Button size="sm" variant="outline" onClick={() => retryPanes(waiting.map((entry) => entry.id))}>Retry now</Button>
    </div>
  );
}

/** Figma 3f.4 `3046:10403`: over a pane whose computer is offline. Its last screen stays underneath. */
function OfflineCard({ label, lastAt, onReconnect }: { label: string; lastAt: number | null; onReconnect(): void }) {
  return (
    <div className="absolute top-[200px] left-1/2 z-10 flex w-[380px] max-w-[calc(100%-24px)] -translate-x-1/2 flex-col items-center gap-2.5 rounded-xl border border-border-default bg-surface-raised p-[18px] shadow-[var(--shadow-float)]">
      <span className="flex size-9 items-center justify-center rounded-full bg-tint-failed text-tint-text-failed"><Icon icon={WifiOff} size={16} /></span>
      <span className="type-body-strong text-text-primary">{label} is offline</span>
      <span className="type-small text-center text-text-muted">{lastAt !== null ? `Output kept to ${clockTime(lastAt)} · ` : ""}resumes when back.</span>
      <Button size="sm" variant="primary" icon={RefreshCw} onClick={onReconnect}>Reconnect</Button>
    </div>
  );
}

const HALF_GAP = 4;

/**
 * Panes laid out from the tree's rectangles, as one flat keyed list: a split, close or swap
 * never remounts a pane, so its xterm and its attachment stay put. 8px gaps; each gap is
 * a drag handle that resizes the two sides.
 */
function PaneCanvas({ layout, tabId, active, priority, fixture, renaming, findOpen }: {
  layout: PaneLayout; tabId: string; active: boolean; priority: number; fixture: boolean; renaming: string | null; findOpen: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const all = leaves(layout.root);
  const rects = leafRects(layout.root);
  const zoomed = layout.zoomed && all.some((leaf) => leaf.id === layout.zoomed) ? layout.zoomed : null;
  const place = (rect: Rect) => {
    const left = rect.x * size.width + (rect.x > 0 ? HALF_GAP : 0);
    const top = rect.y * size.height + (rect.y > 0 ? HALF_GAP : 0);
    const right = (rect.x + rect.w) * size.width - (rect.x + rect.w < 0.999 ? HALF_GAP : 0);
    const bottom = (rect.y + rect.h) * size.height - (rect.y + rect.h < 0.999 ? HALF_GAP : 0);
    return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
  };
  return (
    <div ref={box} className="relative min-h-0 min-w-0 flex-1">
      {size.width > 0 ? all.map((leaf) => {
        const hidden = zoomed !== null && zoomed !== leaf.id;
        const style = zoomed === leaf.id ? { left: 0, top: 0, width: size.width, height: size.height } : place(rects.get(leaf.id)!);
        return (
          <Pane key={leaf.id} leaf={leaf} tabId={tabId} focused={layout.focused === leaf.id} single={all.length === 1 || zoomed === leaf.id} first={leaf.id === all[0]?.id}
            active={active} priority={priority} fixture={fixture} renaming={renaming === leaf.id} hidden={hidden} zoomed={zoomed === leaf.id} style={style}
            find={findOpen && layout.focused === leaf.id && !hidden} />
        );
      }) : null}
      {zoomed === null && size.width > 0 ? dividers(layout.root).map((divider) => (
        <Divider key={`${divider.splitId}-${divider.index}`} tabId={tabId} spec={divider} size={size} />
      )) : null}
    </div>
  );
}

/** The 8px gap between panes doubles as a drag handle that resizes the two sides. */
function Divider({ tabId, spec, size }: { tabId: string; spec: DividerSpec; size: { width: number; height: number } }) {
  const row = spec.axis === "row";
  const extent = row ? spec.rect.w * size.width : spec.rect.h * size.height;
  const style = row
    ? { left: spec.at * size.width - HALF_GAP, top: spec.rect.y * size.height, width: HALF_GAP * 2, height: spec.rect.h * size.height }
    : { left: spec.rect.x * size.width, top: spec.at * size.height - HALF_GAP, width: spec.rect.w * size.width, height: HALF_GAP * 2 };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const handle = event.currentTarget;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const start = row ? event.clientX : event.clientY;
    const startSizes = [...spec.sizes];
    const { index } = spec;
    const move = (moveEvent: PointerEvent) => {
      const delta = ((row ? moveEvent.clientX : moveEvent.clientY) - start) / Math.max(1, extent);
      const next = [...startSizes];
      next[index - 1] = startSizes[index - 1]! + delta;
      next[index] = startSizes[index]! - delta;
      if (next[index - 1]! < 0.1 || next[index]! < 0.1) return;
      update(tabId, (layout) => setSizes(layout, spec.splitId, next));
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  return (
    <div
      role="separator"
      aria-orientation={row ? "vertical" : "horizontal"}
      aria-label="Resize panes"
      onPointerDown={onPointerDown}
      className={`absolute z-[1] ${row ? "cursor-col-resize" : "cursor-row-resize"}`}
      style={style}
    />
  );
}

const KIND_ICON = { cloud: Monitor, "this-mac": Laptop, ssh: Server, "offline-laptop": Laptop } as const;

/** The pane whose header is being dragged (dataTransfer can't be read during dragover). */
let paneDrag: { tabId: string; leafId: string } | null = null;
const ZONE_LABEL: Record<Direction, string> = { left: "Split left", right: "Split right", up: "Split up", down: "Split down" };
const ZONE_RECT: Record<Direction, string> = { left: "inset-y-0 left-0 w-1/2", right: "inset-y-0 right-0 w-1/2", up: "inset-x-0 top-0 h-1/2", down: "inset-x-0 bottom-0 h-1/2" };

function Pane({ leaf, tabId, focused, single, active, priority, fixture, renaming, hidden, zoomed, first, style, find }: {
  leaf: PaneLeaf; tabId: string; focused: boolean; single: boolean; active: boolean; priority: number; fixture: boolean; renaming: boolean; hidden: boolean; zoomed: boolean; first: boolean;
  style: { left: number; top: number; width: number; height: number };
  /** ⌘F's find bar sits on the pane it searches (the focused one), under its header. */
  find: boolean;
}) {
  const client = useClient();
  const { computers } = useComputers();
  const facts = useTerminals((state) => state.facts[factsKey(leaf.target.computer, leaf.target.workspaceId, leaf.target.tabId)]);
  const sample = fixture ? FIXTURE_FACTS[leaf.target.tabId] : undefined;
  const shown: Partial<TerminalFacts> | undefined = sample ?? facts;
  const computer = computers.find((candidate) => candidate.slot === leaf.target.computer);
  const status = fixture ? statusOf(sample as TerminalFacts) : statusOf(facts);
  const name = shown?.name ?? "Terminal";
  const agent = agentOf({ name, ...(shown?.agent ? { agent: shown.agent } : {}) });
  const path = sample?.path ?? (facts ? displayPath(facts.cwd) : "");
  const link = usePaneLink(leaf.id, fixture, first);
  const machineState: MachineState = computer?.health === "offline" || link?.link === "offline" ? "offline"
    : computer?.health === "reconnecting" || link?.link === "reconnecting" ? "reconnecting" : "connected";
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [zone, setZone] = useState<Direction | null>(null);
  const dropTarget = (event: DragEvent<HTMLElement>): Direction | null => {
    if (!paneDrag || paneDrag.tabId !== tabId || paneDrag.leafId === leaf.id) return null;
    const rect = event.currentTarget.getBoundingClientRect();
    return nearestEdge((event.clientX - rect.left) / Math.max(1, rect.width), (event.clientY - rect.top) / Math.max(1, rect.height));
  };

  // A pane on screen gets a live attachment; a warm tab's panes keep theirs.
  useEffect(() => {
    if (fixture) return;
    requestAttachment(leaf.id, hidden && priority === 2 ? 1 : priority);
  }, [leaf.id, priority, hidden, fixture]);
  useEffect(() => () => releaseAttachment(leaf.id), [leaf.id]);

  const ctx = () => shellContext(client);
  const fixtureScreen = fixture ? (FIXTURE_SCREENS[leaf.target.tabId] ?? "") : undefined;

  return (
    <section
      aria-label={`Terminal ${name}`}
      data-pane={leaf.id}
      data-focused={focused || undefined}
      className={`absolute flex flex-col overflow-hidden rounded-md border ${focused && !single ? "border-ring" : "border-border-default"}`}
      style={{ ...style, display: hidden ? "none" : "flex" }}
      onScroll={(event) => { event.currentTarget.scrollTop = 0; }}
      onContextMenu={(event) => { event.preventDefault(); paneActions.focus(tabId, leaf.id); setMenu({ x: event.clientX, y: event.clientY }); }}
      onDragOver={(event) => {
        const edge = dropTarget(event);
        if (!edge) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        if (edge !== zone) setZone(edge);
      }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setZone(null); }}
      onDrop={(event) => {
        const edge = dropTarget(event);
        setZone(null);
        if (!edge || !paneDrag) return;
        event.preventDefault();
        const moved = paneDrag.leafId;
        paneDrag = null;
        update(tabId, (layout) => moveLeaf(layout, moved, leaf.id, edge));
      }}
    >
      <div
        draggable={!single && !renaming}
        onDragStart={(event) => {
          if ((event.target as HTMLElement).closest("button,input")) { event.preventDefault(); return; }
          paneDrag = { tabId, leafId: leaf.id };
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", name);
        }}
        onDragEnd={() => { paneDrag = null; }}
        onMouseDown={() => paneActions.focus(tabId, leaf.id)}
        onDoubleClick={(event) => { if ((event.target as HTMLElement).closest("button")) return; useTerminals.setState({ renaming: leaf.id }); }}
      >
        <PaneHeader
          focused={focused || single}
          zoomed={zoomed}
          status={status}
          mark={<AgentMark agent={agent} label={agent === "shell" ? "Shell" : agent} />}
          title={renaming && !fixture ? <RenameField initial={name} onDone={(value) => {
            useTerminals.setState({ renaming: null });
            if (value !== null) void renamePane(ctx(), leaf.target, value);
          }} /> : name}
          path={path}
          machine={<MachineChip name={computer?.label ?? (leaf.target.computer === "primary" ? "Main computer" : leaf.target.computer)} state={machineState} icon={computer ? KIND_ICON[computer.kind] : Monitor} />}
          onSplitRight={() => void splitPane(ctx(), tabId, "right", leaf.id)}
          onSplitDown={() => void splitPane(ctx(), tabId, "down", leaf.id)}
          onZoom={() => { paneActions.focus(tabId, leaf.id); paneActions.zoom(tabId); }}
          onClose={() => void closePane(ctx(), tabId, leaf.id)}
        />
      </div>
      <div className={`flex min-h-0 flex-1 flex-col ${link?.link === "offline" ? "opacity-50" : ""}`}>
        <XtermSlot leaf={leaf} tabId={tabId} focused={focused} active={active && !hidden} fixture={fixtureScreen} computerOffline={computer?.health === "offline"} />
      </div>
      {link?.link === "offline" ? (
        <OfflineCard
          label={computer?.label ?? (leaf.target.computer === "primary" ? "Main computer" : leaf.target.computer)}
          lastAt={link.lastAt}
          onReconnect={() => retryPanes([leaf.id])}
        />
      ) : null}
      {zone ? (
        <div aria-hidden className={`pointer-events-none absolute z-10 flex items-center justify-center rounded-md border border-tint-text-info bg-tint-info ${ZONE_RECT[zone]}`}>
          <span className="type-small-medium text-tint-text-info">{ZONE_LABEL[zone]}</span>
        </div>
      ) : null}
      {menu ? <PaneMenu tabId={tabId} leafId={leaf.id} at={menu} onClose={() => setMenu(null)} /> : null}
      {find ? <FindBar tabId={tabId} paneId={leaf.id} /> : null}
    </section>
  );
}

function XtermSlot({ leaf, tabId, focused, active, fixture, computerOffline }: { leaf: PaneLeaf; tabId: string; focused: boolean; active: boolean; fixture?: string; computerOffline: boolean }) {
  return <XtermView paneId={leaf.id} target={leaf.target} focused={focused} active={active} computerOffline={computerOffline} {...(fixture !== undefined ? { fixture } : {})} onFocus={() => paneActions.focus(tabId, leaf.id)} />;
}

function RenameField({ initial, onDone }: { initial: string; onDone(value: string | null): void }) {
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(value);
  };
  return (
    <input
      ref={input}
      aria-label="Terminal name"
      defaultValue={initial}
      maxLength={120}
      size={Math.max(8, initial.length + 2)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") finish(event.currentTarget.value);
        if (event.key === "Escape") finish(null);
      }}
      onBlur={(event) => finish(event.currentTarget.value)}
      className="type-mono-medium -my-px rounded-sm border border-border-default bg-surface-base px-1 text-text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
    />
  );
}

/** Pane hints (Figma 3035:638): the four pane keys on the left, "2 panes · fix-ci" on the right. */
function Hints({ panes, name, zoomed }: { panes: number; name: string; zoomed: boolean }) {
  const hints: ReactNode[] = useMemo(() => [
    `${hintKeys(TERMINAL_KEYS.splitRight)} split right`,
    `${hintKeys(TERMINAL_KEYS.splitDown)} split down`,
    `${hintKeys(TERMINAL_KEYS.previousPane)} ${hintKeys(TERMINAL_KEYS.nextPane)} move focus`,
    `${hintKeys(TERMINAL_KEYS.zoom)} ${zoomed ? "restore pane" : "zoom pane"}`,
  ], [zoomed]);
  return (
    <div className="flex h-[26px] shrink-0 items-center gap-4 overflow-hidden px-1">
      {hints.map((hint, index) => <span key={index} className="type-caption whitespace-nowrap text-text-faint">{hint}</span>)}
      <span className="min-w-0 flex-1" />
      <span className="type-caption truncate whitespace-nowrap text-text-faint">{panes === 1 ? "1 pane" : `${panes} panes`}{name ? ` · ${name}` : ""}</span>
    </div>
  );
}
