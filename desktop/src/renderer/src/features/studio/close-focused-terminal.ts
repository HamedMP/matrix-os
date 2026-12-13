import { closePane, leaves } from "@matrix-os/ui/terminal-pane-tree";
import type { ComputerBinding } from "@matrix-os/ui/computers";
import { resolveTerminalAgentStatus } from "@matrix-os/contracts/terminal-agent-status";
import { toast } from "sonner";
import { useTabs, type Tab } from "../../stores/tabs";
import { useShellSessions } from "../../stores/shell-sessions";
import { useStudioPaneTrees } from "../../stores/studio/studio-pane-trees";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { terminalEndProgram, useEndTerminalRequest } from "./EndTerminalDialog";
import { bindFocusedNativeTerminalEnd, bindGuardedTerminalEnd, bindHostedTerminalEnd } from "./guarded-terminal-end";
import { activeStudioMainTerminal, useStudioMainTerminal } from "./studio-main-terminal";
import type { StudioPaneDescription } from "./studio-pane-context";

export const STUDIO_CLOSE_TERMINAL_PANE = "matrix:studio-close-terminal-pane";
export const STUDIO_CAPTURE_TERMINAL_CLOSE = "matrix:studio-capture-terminal-close";
export interface StudioCaptureTerminalClose {
  terminal: string;
  add(tabId: string, close: () => void): void;
}
/** `focused-end` (⌘⇧W): end the focused pane's terminal with the foreground proof, never just hide it. */
export type StudioCloseIntent = "hide" | "end" | "focused" | "focused-end";
export interface StudioCloseRequest { tabId: string; intent: StudioCloseIntent; terminal?: string }

export function currentStudioTerminalTab(id: string): Tab | undefined {
  const { tabs, activeTabId } = useTabs.getState();
  const main = activeStudioMainTerminal(useStudioMainTerminal.getState().selection, activeTabId);
  return main?.tab.id === id ? main.tab : tabs.find((tab) => tab.id === id);
}

/** Aggregate tabs own their selected session outside the shared tab record. */
export interface StudioPaneCloseOrigin {
  current(): string | undefined;
  replace(sessionName: string): void;
}

/** Snapshot the attached leaf before End awaits a gateway result. */
export function captureTerminalPaneClose(tab: Tab, closeWindow: () => void, aggregate?: StudioPaneCloseOrigin, requestedTerminal?: string) {
  const origin = aggregate ? aggregate.current() : tab.sessionName;
  if (!origin) return;
  const generation = captureRuntimeGeneration();
  const currentTree = () => {
    const saved = useStudioPaneTrees.getState().trees[tab.id];
    return saved?.origin === origin ? saved.tab : undefined;
  };
  const tree = currentTree();
  const focus = tree && leaves(tree.root).find((leaf) => requestedTerminal ? leaf.terminal === requestedTerminal : leaf.id === tree.focus);
  if (requestedTerminal && !tree && requestedTerminal !== origin) return;
  if (tree && !focus) return;
  const name = focus?.terminal ?? origin;
  const currentTab = () => isCurrentRuntimeGeneration(generation) && currentStudioTerminalTab(tab.id);
  const currentOrigin = () => {
    const live = currentTab();
    return live ? aggregate ? aggregate.current() : live.sessionName : undefined;
  };
  const currentTarget = () => {
    if (currentOrigin() !== origin) return false;
    const now = currentTree();
    return now ? leaves(now.root).some((leaf) => leaf.terminal === name && (!focus || leaf.id === focus.id)) : !focus;
  };
  const closeView = () => {
    if (!currentTab()) return;
    const now = currentTree();
    if (currentOrigin() !== origin && !(aggregate && now)) return;
    if (!now) {
      if (!focus && currentOrigin() === origin) closeWindow();
      return;
    }
    // The target may have been hidden or replaced while End was in flight.
    const leaf = leaves(now.root).find((item) => item.terminal === name && (!focus || item.id === focus.id));
    if (!leaf) return;
    const next = closePane(now, leaf.id);
    if (!next) { if (currentOrigin() === origin) closeWindow(); return; }
    // The tab's root session also identifies it during the periodic gateway reconciliation.
    const nextOrigin = name === origin ? leaves(next.root)[0]!.terminal : origin;
    useStudioPaneTrees.getState().save(tab.id, { origin: nextOrigin, tab: next });
    if (nextOrigin !== origin && currentOrigin() === origin) {
      if (aggregate) aggregate.replace(nextOrigin);
      else {
        const main = useStudioMainTerminal.getState().selection;
        if (main?.tab.id === tab.id) useStudioMainTerminal.setState({ selection: { ...main, tab: { ...main.tab, sessionName: nextOrigin } } });
        else useTabs.setState((state) => ({ tabs: state.tabs.map((item) => item.id === tab.id ? { ...item, sessionName: nextOrigin } : item) }));
      }
    }
  };

  const isFinalPane = () => currentTree()?.root.type !== "split";
  return { name, currentTarget, closeView, isFinalPane };
}

export function captureStudioTerminalViews(terminal: string, closeTab: (id: string) => void, skipId?: string): () => void {
  const closeViews: Array<{ tabId: string; close: () => void }> = [];
  window.dispatchEvent(new CustomEvent<StudioCaptureTerminalClose>(STUDIO_CAPTURE_TERMINAL_CLOSE, {
    detail: {
      terminal, add: (tabId, close) => { if (tabId !== skipId) closeViews.push({ tabId, close }); },
    },
  }));
  // The host can unmount hidden tabs. Their exact pane stores still need reconciliation.
  for (const tab of useTabs.getState().tabs) {
    if (tab.id === skipId || tab.kind !== "terminal" || tab.sharedScopeId || closeViews.some((view) => view.tabId === tab.id)) continue;
    const captured = captureTerminalPaneClose(tab, () => closeTab(tab.id), undefined, terminal);
    if (captured) closeViews.push({ tabId: tab.id, close: captured.closeView });
  }
  return () => { for (const view of closeViews) view.close(); };
}

export function requestTerminalPaneClose(tab: Tab, closeWindow: () => void, intent: StudioCloseIntent, describe?: (terminal: string) => StudioPaneDescription, aggregate?: StudioPaneCloseOrigin, binding?: ComputerBinding, requestedTerminal?: string) {
  const captured = captureTerminalPaneClose(tab, closeWindow, aggregate, requestedTerminal);
  if (!captured) return;
  const { name, closeView, isFinalPane } = captured;
  if (intent === "hide" || (intent === "focused" && !isFinalPane())) { closeView(); return; }
  const currentTarget = () => captured.currentTarget() && (intent !== "focused" || isFinalPane());
  const pane = describe?.(name);
  const focusedIntent = intent === "focused" || intent === "focused-end";
  const focused = focusedIntent
    ? bindFocusedNativeTerminalEnd(name, pane?.nativeEnd) ?? bindHostedTerminalEnd(name, binding, true)
    : null;
  // Without a foreground proof (hosted runtimes don't report it yet) ⌘W on the last pane falls back to the
  // same guarded End as ⌘⇧W, which still asks first whenever the session says a program is running.
  const guarded = focusedIntent && focused ? null : bindGuardedTerminalEnd(name, binding);
  const end = focused?.end ?? guarded;
  if (!end || !currentTarget()) { toast.error("Couldn't end this terminal."); return; }
  const closeOtherViews = captureStudioTerminalViews(name, (id) => useTabs.getState().closeTab(id), tab.id);
  const closeEndedViews = () => { closeView(); closeOtherViews(); };
  const session = useShellSessions.getState().sessions.find((item) => item.name === name);
  const title = session?.subtitle || pane?.title || tab.title;
  const confirm = (program: string, confirmedEnd: () => Promise<boolean | undefined>) => useEndTerminalRequest.getState().request({
    tabId: tab.id, sessionName: name, program, title,
    shortcut: { currentTarget, closeView: closeEndedViews, end: async () => (await confirmedEnd()) === true },
  });
  const program = focused?.foreground ? resolveTerminalAgentStatus({ foreground: focused.foreground }, { nowMs: Date.now() }).program?.name
    : terminalEndProgram(pane, session);
  if (!program) {
    void end().then((ended) => {
      if (ended) { closeEndedViews(); return; }
      if (ended !== false) return;
      // A focused End is refused when a program the user never confirmed is running. Ask, then end it unproven.
      const unproven = focused ? bindGuardedTerminalEnd(name, binding) : null;
      if (unproven && currentTarget()) confirm("A program", unproven);
      else toast.error("Couldn't end this terminal.");
    });
    return;
  }
  confirm(program, end);
}
