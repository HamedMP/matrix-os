// Studio shell wiring (ENG-732): document scope for the palette, terminal
// session polling, keyboard shortcuts, tab history and the Settings section.
import { useEffect, useState } from "react";
import { useTabs } from "../../stores/tabs";
import { useConnection } from "../../stores/connection";
import { useShellSessions } from "../../stores/shell-sessions";
import { useStudioLayout } from "../../stores/studio-layout";
import { useUi } from "../../stores/ui";
import { resolveSettingsSectionId, type SettingsSectionId } from "../settings/SettingsView";
import { EMPTY_TAB_HISTORY, resolveStudioShortcut, sessionTitle, stepTabHistory, visitTab, type TabHistory } from "./studio-model";

/** Body attribute, session polling and keyboard shortcuts while Studio is mounted. */
export function useStudioEnvironment() {
  const api = useConnection((s) => s.api);
  // Studio's palette applies on <body> so portaled menus and the command
  // palette match; Desktop never sees it.
  useEffect(() => {
    document.body.setAttribute("data-studio", "");
    return () => document.body.removeAttribute("data-studio");
  }, []);

  useEffect(() => {
    if (!api) return;
    void useShellSessions.getState().load(api);
    const timer = window.setInterval(() => { void useShellSessions.getState().load(api); }, 20_000);
    return () => window.clearInterval(timer);
  }, [api]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { tabs: current, activeTabId: activeId, focusTab } = useTabs.getState();
      const action = resolveStudioShortcut(event, current.map((t) => t.id), activeId);
      if (!action) return;
      event.preventDefault();
      if (action.type === "focus-tab") focusTab(action.tabId);
      else if (action.type === "toggle-sidebar") useStudioLayout.getState().toggleSidebar();
      else useStudioLayout.getState().toggleRightPanel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  return async () => {
    if (!api) return;
    const created = await useShellSessions.getState().create(api);
    if (created) useTabs.getState().openTab({ kind: "terminal", sessionName: created.name, title: sessionTitle(created) });
  };
}

/** Back/forward over the tabs the user focused, skipping closed ones. */
export function useTabHistory(activeTabId: string | null, tabIds: readonly string[]) {
  const [history, setHistory] = useState<TabHistory>(EMPTY_TAB_HISTORY);
  useEffect(() => {
    if (activeTabId) setHistory((h) => visitTab(h, activeTabId));
  }, [activeTabId]);
  const step = (direction: -1 | 1) => {
    const next = stepTabHistory(history, direction, tabIds);
    if (!next) return;
    setHistory(next);
    useTabs.getState().focusTab(next.entries[next.index]!);
  };
  return {
    canBack: stepTabHistory(history, -1, tabIds) !== null,
    canForward: stepTabHistory(history, 1, tabIds) !== null,
    step,
  };
}

/** Settings is controlled in Studio so it can host the nav; honors deep links. */
export function useStudioSettingsSection() {
  const [section, setSection] = useState<SettingsSectionId>("agents-providers");
  const requested = useUi((s) => s.requestedSettingsSection);
  useEffect(() => {
    if (!requested) return;
    const resolved = resolveSettingsSectionId(requested);
    if (resolved) setSection(resolved);
    useUi.getState().clearRequestedSettingsSection();
  }, [requested]);
  return [section, setSection] as const;
}
