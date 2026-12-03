// Herdr's tabs as pane tabs (spec 2720): which one a terminal is in, what is
// left out of view, and this window's own focus and zoom on each. Nothing here
// is stored or sent to Herdr.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { leaves, pruneTab, type PaneTab } from "@matrix-os/ui/terminal-pane-tree";
import type { TerminalSidebarRow } from "@matrix-os/ui/terminal-status-sidebar";
import type { HerdrLayout, HerdrTab } from "../../../../shared/herdr-layouts";
import { hasHerdrLayout, herdrPaneTab, herdrTabOf } from "./herdr-pane-tabs";
import type { OpenTabGroup } from "./use-open-tabs";
import { sshMachineId } from "./use-terminal-status";

/** A terminal can be in the layout before it is listed. */
const UNLISTED_MS = 5_000;
const MAX_VIEWS = 256;

/** The focused terminal's row key, and whether its pane is zoomed. */
interface HerdrTabView { focus: string; zoom: boolean }

export interface HerdrPanes {
  /** The Herdr tab a terminal is shown in, or null: it then shows alone, or in this window's own panes. */
  tabOf(key: string): PaneTab | null;
  /** That tab for the tab bar: its own name, if it has one, and the pane this window last focused in it. */
  groupOf(key: string): OpenTabGroup | null;
  /** False on a machine whose layout is Herdr's. */
  editable(key: string): boolean;
  /** Zooms the tab a terminal is in on that terminal, or restores the tab. */
  setZoom(key: string, zoom: boolean): void;
}

const terminalsOf = (tab: PaneTab) => leaves(tab.root).map((leaf) => leaf.terminal);
const machineOf = (key: string) => key.slice(0, Math.max(0, key.indexOf("|")));

/** Terminals that have been in a layout for 5 s, so one that is not listed by now is gone. */
function useSettledTerminals(drawn: ReadonlyMap<HerdrTab, PaneTab>): ReadonlySet<string> {
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  // The change each terminal appeared in. Bounded, like `settled`, by the panes in the current layouts.
  const appeared = useRef(new Map<string, symbol>());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  // react-doctor-disable-next-line react-doctor/effect-needs-cleanup -- a later change must not cancel this timer; the next effect clears them all on unmount
  useEffect(() => {
    const before = appeared.current;
    const change = Symbol("layout change");
    const now = new Map([...drawn.values()].flatMap(terminalsOf).map((key) => [key, before.get(key) ?? change]));
    appeared.current = now;
    setSettled((current) => ([...current].every((key) => now.has(key)) ? current : new Set([...current].filter((key) => now.has(key)))));
    if (![...now.values()].includes(change)) return;
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      // Not one that left and came back since: it has a timer of its own.
      const due = [...appeared.current].filter(([, since]) => since === change).map(([key]) => key);
      setSettled((current) => new Set([...current, ...due]));
    }, UNLISTED_MS);
    timers.current.add(timer);
  }, [drawn]);
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
      appeared.current = new Map();
    };
  }, []);
  return settled;
}

export function useHerdrPanes(options: {
  layouts: readonly HerdrLayout[];
  rows: readonly TerminalSidebarRow[];
  selectedKey: string | null;
  /** The machine's terminals are fully listed, so a pane whose terminal is missing is really gone. */
  listed(machineId: string): boolean;
}): HerdrPanes {
  const { layouts, rows, selectedKey, listed } = options;
  const managed = useMemo(() => new Set(layouts.filter(hasHerdrLayout).map((layout) => sshMachineId(layout.machine))), [layouts]);
  const drawn = useMemo(() => new Map(layouts.filter(hasHerdrLayout).flatMap((layout) => layout.spaces).flatMap((space) => space.tabs)
    .flatMap((tab): Array<[HerdrTab, PaneTab]> => {
      const paneTab = herdrPaneTab(tab);
      return paneTab ? [[tab, paneTab]] : [];
    })), [layouts]);
  const settled = useSettledTerminals(drawn);
  // Only what is shown: the layout itself stays Herdr's. An unchanged tab stays the same object.
  const visible = useMemo(() => {
    const present = new Set(rows.map((row) => row.key));
    // A pushed `offline` is newer than the ssh list, which is polled: those terminals are out of reach, not gone.
    const ready = new Set(layouts.filter((layout) => layout.state === "ready").map((layout) => sshMachineId(layout.machine)));
    const complete = (machineId: string) => ready.has(machineId) && listed(machineId);
    return new Map([...drawn].map(([tab, paneTab]) => [
      tab, pruneTab(paneTab, (key) => present.has(key) || !settled.has(key) || !complete(machineOf(key))),
    ]));
  }, [drawn, layouts, listed, rows, settled]);

  // By machine and tab, the one changed last at the end.
  const [views, setViews] = useState<ReadonlyMap<string, HerdrTabView>>(new Map());
  const find = useCallback((key: string) => {
    const found = herdrTabOf(layouts, key);
    const tab = found ? visible.get(found.tab) : null;
    if (!found || !tab || !terminalsOf(tab).includes(key)) return null;
    return { id: `${found.machine}|${found.tab.id}`, name: found.tab.name.trim(), tab };
  }, [layouts, visible]);

  /** Focus moves to this terminal. Its tab's zoom moves along, unless the pane it was on has left. */
  const setView = useCallback((key: string, zoom?: boolean) => {
    const found = find(key);
    if (!found) return;
    setViews((current) => {
      const view = current.get(found.id);
      const next = { focus: key, zoom: zoom ?? (view !== undefined && view.zoom && terminalsOf(found.tab).includes(view.focus)) };
      if (view?.focus === next.focus && view.zoom === next.zoom) return current;
      const views = new Map(current);
      views.delete(found.id);
      views.set(found.id, next);
      return new Map([...views].slice(-MAX_VIEWS));
    });
  }, [find]);
  // The selection lives in the window; each tab remembers the last one it had.
  useEffect(() => { if (selectedKey) setView(selectedKey); }, [selectedKey, setView]);

  return {
    tabOf: useCallback((key: string) => {
      const found = find(key);
      if (!found) return null;
      const view = views.get(found.id);
      const focus = leaves(found.tab.root).find((leaf) => leaf.terminal === view?.focus)?.id;
      return focus ? { ...found.tab, focus, zoom: view?.zoom ? focus : null } : found.tab;
    }, [find, views]),
    groupOf: useCallback((key: string) => {
      const found = find(key);
      if (!found) return null;
      const terminals = terminalsOf(found.tab);
      const focus = views.get(found.id)?.focus;
      return {
        id: found.id, terminals, ...(found.name ? { name: found.name } : {}), ...(focus && terminals.includes(focus) ? { focus } : {}),
      };
    }, [find, views]),
    editable: useCallback((key: string) => !managed.has(machineOf(key)), [managed]),
    setZoom: setView,
  };
}
