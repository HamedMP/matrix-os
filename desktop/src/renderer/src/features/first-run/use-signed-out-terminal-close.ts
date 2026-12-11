import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import { toast } from "sonner";
import { closePane, leaves } from "@matrix-os/ui/terminal-pane-tree";
import { LOCAL_TERMINAL_SESSION_PREFIX, type LocalTerminalFact } from "../../../../shared/local-terminals";
import { onEvent } from "../../lib/operator";
import { useStudioPaneTrees } from "../../stores/studio/studio-pane-trees";
import { terminalEndProgram, useEndTerminalRequest } from "../studio/EndTerminalDialog";
import { bindFocusedNativeTerminalEnd, bindGuardedTerminalEnd } from "../studio/guarded-terminal-end";
import type { StudioPaneDescription } from "../studio/studio-pane-context";
import type { useSignedOutTerminalTabs } from "./use-signed-out-terminal-tabs";

export function useSignedOutTerminalClose(
  confirmId: string,
  tabs: ReturnType<typeof useSignedOutTerminalTabs>,
  paneTabId: (id: string) => string,
  facts: ReadonlyMap<string, LocalTerminalFact>,
  describe: (sessionName: string) => StudioPaneDescription,
  closeForegroundProject?: () => void,
) {
  const scope = useRef<{ facts: ReadonlyMap<string, LocalTerminalFact>; openIds: readonly string[] } | null>(null);
  useLayoutEffect(() => { scope.current = { facts, openIds: tabs.openIds }; });
  useLayoutEffect(() => () => {
    scope.current = null;
    const pending = useEndTerminalRequest.getState().pending;
    if (pending?.tabId === confirmId) useEndTerminalRequest.getState().clear();
  }, [confirmId]);

  function capture(ownerId: string, name: string) {
    const id = paneTabId(ownerId);
    const tree = () => useStudioPaneTrees.getState().trees[id];
    const saved = tree();
    const leaf = saved && leaves(saved.tab.root).find((item) => item.terminal === name);
    if (saved && !leaf || !saved && name !== `${LOCAL_TERMINAL_SESSION_PREFIX}${ownerId}`) return null;
    const currentTarget = () => {
      if (!scope.current?.openIds.includes(ownerId)) return false;
      const current = tree();
      return current ? leaves(current.tab.root).some((item) => item.terminal === name && (!leaf || item.id === leaf.id)) : !leaf;
    };
    const closeView = () => {
      if (!currentTarget()) return;
      const current = tree();
      const pane = current && leaves(current.tab.root).find((item) => item.terminal === name);
      const next = current && pane && closePane(current.tab, pane.id);
      if (current && next) useStudioPaneTrees.getState().save(id, { ...current, tab: next });
      else tabs.closeTab(ownerId);
    };
    return { currentTarget, closeView };
  }

  const end = (name: string, ownerId?: string, focused = false) => {
    const address = name.slice(LOCAL_TERMINAL_SESSION_PREFIX.length);
    const fact = scope.current?.facts.get(address);
    const endSession = focused
      ? bindFocusedNativeTerminalEnd(name, { createdAtMs: fact?.createdAtMs, foreground: fact?.foreground ?? undefined })?.end
      : bindGuardedTerminalEnd(name);
    if (!name.startsWith(LOCAL_TERMINAL_SESSION_PREFIX) || !endSession) return;
    const view = ownerId ? capture(ownerId, name) : null;
    if (ownerId && !view) return;
    const currentTarget = () => {
      const live = scope.current?.facts.get(address);
      const split = focused && ownerId && useStudioPaneTrees.getState().trees[paneTabId(ownerId)]?.tab.root.type === "split";
      return Boolean(live && !live.finished && !split && (!view || view.currentTarget()));
    };
    if (!currentTarget()) return;
    const pane = describe(name);
    const closeView = () => view?.closeView();
    const program = focused && fact?.foreground ? terminalEndProgram({ program: fact.foreground }) : pane.program?.name;
    if (program) {
      useEndTerminalRequest.getState().request({
        tabId: confirmId, title: pane.title, program, sessionName: name,
        shortcut: { currentTarget, closeView, end: endSession },
      });
    } else {
      void endSession().then((ended) => {
        if (ended) closeView();
        else if (scope.current) toast.error("Couldn't end this terminal.");
      });
    }
  };

  const handleShortcut = useEffectEvent((id: string) => {
    if (closeForegroundProject) {
      if (id === "tabs.close") closeForegroundProject();
      return;
    }
    if (!tabs.activeId || (id !== "tabs.close" && id !== "terminal.end")) return;
    const saved = useStudioPaneTrees.getState().trees[paneTabId(tabs.activeId)]?.tab;
    const name = saved ? leaves(saved.root).find((pane) => pane.id === saved.focus)?.terminal : `${LOCAL_TERMINAL_SESSION_PREFIX}${tabs.activeId}`;
    if (!name) return;
    if (id === "terminal.end") end(name, tabs.activeId);
    else if (saved?.root.type === "split") capture(tabs.activeId, name)?.closeView();
    else end(name, tabs.activeId, true);
  });
  useEffect(() => onEvent("shortcut:action", ({ id, phase }) => {
    if (phase !== "up") handleShortcut(id);
  }), []);

  return end;
}
