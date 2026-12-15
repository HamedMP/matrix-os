import { useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { SquareTerminal } from "lucide-react";
import { closePane, focusPane, leaves, movePane, resizeFocusedPane, resizeSplit, singlePaneTab, splitPane, toggleZoom, type PaneTab } from "@matrix-os/ui/terminal-pane-tree";
import type { TerminalPaneAction } from "@matrix-os/contracts";
import { createPaneAttachManager, type ExactPaneAttachment } from "../terminal/terminal-runtime";
import { useConnection } from "../../stores/connection";
import type { StudioTerminalBirth } from "../../stores/tabs";
import { bindExactStudioTerminal, type VerifyExactTerminal } from "./desktop-exact-terminal";
import type { AttachManager } from "../terminal/attach-manager";
import TerminalView from "../terminal/TerminalView";
import { TerminalPaneTree } from "../terminal-window/TerminalPaneTree";

export interface StudioPaneTerminal {
  title: string;
  computerName: string;
  cwd?: string;
  live: boolean;
}

const MAX_SAVED_PANE_TABS = 50;
const usePaneTabs = create<{ tabs: Record<string, PaneTab>; save(id: string, value: PaneTab): void }>()((set) => ({
  tabs: {},
  save: (id, value) => set(({ tabs }) => {
    const next = { ...tabs, [id]: value };
    const keys = Object.keys(next);
    if (keys.length > MAX_SAVED_PANE_TABS) delete next[keys.find((key) => key !== id)!];
    return { tabs: next };
  }),
}));
const newPaneId = () => crypto.randomUUID();

function EmbeddedTerminal({ sessionName, snapshotKey, active, focused, exact, onPaneAction }: {
  exact?: ExactPaneAttachment; sessionName: string; snapshotKey: string; active: boolean; focused: boolean; onPaneAction(action: TerminalPaneAction): void;
}) {
  const [manager, setManager] = useState<AttachManager | null>(null);
  useEffect(() => {
    const instance = createPaneAttachManager(exact);
    setManager(instance);
    return () => instance.dispose();
  }, [exact]);
  return manager ? <TerminalView sessionName={sessionName} snapshotKey={snapshotKey} active={active} focused={focused}
    controlsHost={null} attachManager={manager} onPaneAction={onPaneAction} /> : null;
}

export function DesktopStudioTerminalPane({ tabId, sessionName, authority, native, title, computerName, active, exactBirth, computerId, verifyExact, describe, close, createBeside }: {
  tabId: string; sessionName: string; authority: string; native: boolean; title: string; computerName: string; active: boolean;
  exactBirth?: StudioTerminalBirth; computerId?: string; verifyExact?: VerifyExactTerminal;
  describe(sessionName: string): StudioPaneTerminal | undefined;
  close(): void;
  createBeside(sessionName: string): Promise<string | null>;
}) {
  const exactAuthority = exactBirth?.authority;
  const incarnation = exactBirth?.incarnation;
  const source = exactBirth?.source;
  const exactApi = useConnection((state) => exactAuthority ? state.api : null);
  const exact = useMemo(() => exactApi && computerId && exactAuthority && incarnation
    ? bindExactStudioTerminal(computerId, sessionName, { authority: exactAuthority, incarnation, source }, verifyExact) : null,
  [computerId, exactApi, exactAuthority, incarnation, sessionName, source, verifyExact]);
  function describePane(name: string) {
    if (name === sessionName && exactBirth && !exact?.current()) return undefined;
    return describe(name);
  }
  const solo = useMemo(() => singlePaneTab(sessionName, newPaneId), [sessionName]);
  const layoutKey = JSON.stringify([authority, tabId]);
  const saved = usePaneTabs((state) => state.tabs[layoutKey]);
  const tab = saved ?? solo;
  const latest = () => usePaneTabs.getState().tabs[layoutKey] ?? solo;
  const save = (next: PaneTab) => usePaneTabs.getState().save(layoutKey, next);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const [splitFailed, setSplitFailed] = useState(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const split = async (id: string, source: string, side: "right" | "down") => {
    if (exactBirth?.source === "hosted-herdr" || inFlight.current || !describePane(source)?.live || !splitPane(latest(), id, side, "pending", newPaneId)) return;
    inFlight.current = true;
    try {
      const created = await createBeside(source);
      if (!mounted.current) return;
      const next = created ? splitPane(latest(), id, side, created, newPaneId) : null;
      if (next) save(next);
      setSplitFailed(!next);
    } finally { inFlight.current = false; }
  };

  const run = (id: string, action: TerminalPaneAction) => {
    const current = latest();
    const leaf = leaves(current.root).find((pane) => pane.id === id);
    if (!leaf) return;
    const focused = { ...current, focus: leaf.id };
    switch (action.type) {
      case "split": void split(leaf.id, leaf.terminal, action.direction); return;
      case "focus": save(focusPane(focused, action.direction)); return;
      case "resize": save(resizeFocusedPane(focused, action.direction)); return;
      case "fullscreen": if (current.root.type === "split") save(toggleZoom(focused)); return;
      case "close": {
        const remaining = closePane(focused, leaf.id);
        if (remaining) save(remaining);
        else close();
      }
    }
  };

  return <div className={source === "hosted-herdr"
    ? "relative flex min-h-0 min-w-0 flex-1 flex-col ph-no-capture"
    : "relative flex min-h-0 min-w-0 flex-1 flex-col"} data-studio-panes={leaves(tab.root).length}>
    <TerminalPaneTree embedded tab={tab} paneInfo={(leaf) => {
      const pane = describePane(leaf.terminal) ?? { title: leaf.terminal === sessionName ? title : leaf.terminal, computerName, cwd: undefined };
      return { title: pane.title, detail: [pane.computerName, pane.cwd].filter(Boolean).join(" · "),
        icon: <SquareTerminal size={13} aria-hidden />, canSplit: source !== "hosted-herdr" };
    }}
      renderPane={(leaf, focused) => {
        const terminal = describePane(leaf.terminal);
        const exactLeaf = leaf.terminal === sessionName ? exact ?? undefined : undefined;
        if (leaf.terminal === sessionName && exactBirth && !exactLeaf?.current()) {
          return <p role="status">Terminal unavailable on this computer</p>;
        }
        const live = active && terminal?.live === true;
        const snapshotKey = native ? leaf.terminal : JSON.stringify(exactLeaf
          ? [authority, leaf.terminal, exactLeaf.expectedIncarnation] : [authority, leaf.terminal]);
        return <>
          <EmbeddedTerminal sessionName={leaf.terminal} snapshotKey={snapshotKey} exact={exactLeaf}
            active={live} focused={live && focused} onPaneAction={(action) => run(leaf.id, action)} />
          {terminal?.live ? null : <p role="status">{terminal ? "Terminal finished" : "Terminal unavailable on this computer"}</p>}
        </>;
      }}
      onPaneButton={(id, button) => {
        if (button === "split-right" || button === "split-down") run(id, { type: "split", direction: button === "split-right" ? "right" : "down" });
        else run(id, { type: button === "zoom" ? "fullscreen" : "close" });
      }}
      onFocus={(id) => save({ ...latest(), focus: id })}
      onResize={(id, ratio) => save(resizeSplit(latest(), id, ratio))}
      onMove={(source, target, edge) => save(movePane(latest(), source, target, edge, newPaneId))} />
    {splitFailed ? <div role="status">Couldn’t start a sibling pane.</div> : null}
  </div>;
}
