import type { MatrixClient } from "@matrix-os/client";
import type { ShellContext, Tab } from "@/platform/feature";
import { useComputersStore } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { askConfirm } from "@/shell/confirm";
import { cleanName, createTab, deleteTab, ensureWorkspace, folderName, renameTab, TerminalApiError } from "./api";
import { computerBase, markSeen as markSeenRemote, refreshNow } from "./events";
import { createLocal, isLocal, LOCAL_WORKSPACE, localBridge, localCall, renameLocal, THIS_MAC } from "./local";
import {
  focus, focusCycle, focusDirection, focusedLeaf, leaves, removeLeaf, resize, retarget, sameTarget, singlePane, split, swapDirection,
  toggleZoom, type Direction, type PaneLayout, type PaneTarget,
} from "./layout";
import { FIXTURE_FACTS } from "./fixtures";
import { hintKeys } from "./hints";
import { TERMINAL_KEYS } from "./keymap";
import { factsKey, isBusy, statusOf, titleOf, type TerminalFacts } from "./model";
import { useTerminals } from "./store";

/**
 * What every terminal button, key and menu does. Each action changes the pane layout
 * (client side, Herdr model) and/or the computer's terminals through the gateway.
 */

export const TERMINAL_KIND = "terminal";
const DEFAULT_CWD = "projects";

export const isTerminalTab = (tab: Tab | null | undefined): tab is Tab => tab?.kind === TERMINAL_KIND;

/** True for This Mac (its terminals live in the app's herdr-core, not behind a gateway). */
export function isThisMac(computer: string): boolean {
  if (computer === THIS_MAC) return true;
  return useComputersStore.getState().computers.some((candidate) => candidate.slot === computer && candidate.kind === "this-mac");
}

/** Clears a terminal's Done mark on every device (computer events socket, or This Mac's core). */
function markSeen(computer: string, workspaceId: string, tabId: string): void {
  if (workspaceId === LOCAL_WORKSPACE) {
    void localCall("local-terminal:seen", tabId).catch((error: unknown) => console.warn("[studio] seen not sent", error instanceof Error ? error.message : "unknown"));
    return;
  }
  markSeenRemote(computer, workspaceId, tabId);
}

/** The primary terminal a shell tab was opened for (its params). */
export function tabTarget(tab: Tab): PaneTarget | null {
  const { workspaceId, tabId } = tab.params;
  if (typeof workspaceId !== "string" || typeof tabId !== "string" || !tab.computer) return null;
  return { computer: tab.computer, workspaceId, tabId };
}

export function layoutOf(tab: Tab): PaneLayout | null {
  const stored = useTerminals.getState().layouts[tab.id];
  if (stored) return stored;
  const target = tabTarget(tab);
  if (!target) return null;
  const layout = singlePane(target, `${tab.id}-root`);
  useTerminals.getState().setLayout(tab.id, layout);
  return layout;
}

const factsOf = (target: PaneTarget) => useTerminals.getState().facts[factsKey(target.computer, target.workspaceId, target.tabId)];

/** Keeps the shell tab's title and badge on the focused pane's terminal. */
export function syncTab(tabId: string): void {
  const tab = useWorkspace.getState().tabs.find((candidate) => candidate.id === tabId);
  const layout = useTerminals.getState().layouts[tabId];
  if (!tab || !layout || tab.params.fixture) return;
  const all = leaves(layout.root).map((leaf) => factsOf(leaf.target));
  const facts = factsOf(focusedLeaf(layout).target);
  if (!facts) return;
  // The tab shows the most urgent status of its panes (Herdr: a spinner while any pane works).
  const statuses = all.map(statusOf);
  const status = statuses.includes("needs-you") ? "needs-you" : statuses.includes("working") ? "working" : statusOf(facts);
  const title = titleOf(facts);
  if (tab.title !== title || tab.status !== status) useWorkspace.getState().updateTab(tabId, { title, status });
}

/** Opens a terminal: its pane if it already shows in a tab, else a tab of its own. */
export function openTerminal(ctx: Pick<ShellContext, "openTab">, target: PaneTarget): void {
  const { layouts } = useTerminals.getState();
  const tabs = useWorkspace.getState().tabs;
  for (const tab of tabs) {
    const layout = layouts[tab.id];
    const leaf = layout && leaves(layout.root).find((candidate) => sameTarget(candidate.target, target));
    if (layout && leaf) {
      useTerminals.getState().setLayout(tab.id, focus(layout, leaf.id));
      useWorkspace.getState().activateTab(tab.id);
      markSeen(target.computer, target.workspaceId, target.tabId);
      return;
    }
  }
  const facts = factsOf(target);
  ctx.openTab({
    id: `terminal-${target.tabId}`,
    kind: TERMINAL_KIND,
    title: facts ? titleOf(facts) : "Terminal",
    computer: target.computer,
    ...(facts ? { status: statusOf(facts) } : {}),
    params: { workspaceId: target.workspaceId, tabId: target.tabId },
  });
  markSeen(target.computer, target.workspaceId, target.tabId);
}

export function failed(ctx: Pick<ShellContext, "notify">, title: string, error: unknown): void {
  console.warn(`[studio] ${title}`, error instanceof Error ? error.message : "unknown");
  const body = error instanceof TerminalApiError && error.code === "rate_limited" ? "Too many at once. Try again in a moment."
    : error instanceof TerminalApiError && error.code === "unavailable" ? "This computer's terminals aren't ready yet."
    : "Try again in a moment.";
  ctx.notify({ id: "terminal-failed", tone: "error", title, body });
}

/** A project to start a terminal in: its gateway id (the project workspace) and its folder under home. */
export interface ProjectRef { id: string; cwd: string }

/**
 * Starts a terminal on a computer: in the project's workspace and folder when one is given,
 * else beside the focused one (same workspace and folder) when it runs there.
 */
export async function startTerminal(client: MatrixClient, computer: string, near?: PaneTarget, project?: ProjectRef, command?: string[], given?: string): Promise<PaneTarget> {
  if (isThisMac(computer) && localBridge()) {
    const nearFolder = near && isLocal(near) ? factsOf(near)?.cwd : undefined;
    const folder = project?.cwd ?? (nearFolder && !nearFolder.startsWith("/") && !nearFolder.startsWith("~") ? nearFolder : undefined);
    return { computer, workspaceId: LOCAL_WORKSPACE, tabId: await createLocal(folder ? { folder } : {}) };
  }
  const base = await computerBase(client, computer);
  const nearFacts = !project && near && near.computer === computer ? factsOf(near) : undefined;
  const workspaceId = project ? (await ensureWorkspace(base, project.id)).id : nearFacts?.workspaceId ?? (await ensureWorkspace(base)).id;
  const cwd = project?.cwd ?? (nearFacts?.cwd || DEFAULT_CWD);
  const taken = Object.values(useTerminals.getState().facts).filter((facts) => facts.computer === computer).map((facts) => facts.name);
  const name = given ?? folderName(cwd, taken);
  const tab = await createTab(base, workspaceId, { name, cwd, ...(command ? { command } : {}) });
  return { computer, workspaceId, tabId: tab.id };
}

/** New terminal on a computer (and project). `split` puts it beside the focused pane instead of a new tab. */
export async function newTerminal(ctx: ShellContext, computer: string, options: { project?: ProjectRef; split?: boolean } = {}): Promise<void> {
  const active = isTerminalTab(ctx.activeTab) ? layoutOf(ctx.activeTab) : null;
  try {
    const target = await startTerminal(ctx.client, computer, active ? focusedLeaf(active).target : undefined, options.project);
    if (options.split && active && ctx.activeTab) showBeside(ctx.activeTab.id, target, "right");
    else openTerminal(ctx, target);
  } catch (error: unknown) {
    failed(ctx, "Couldn't start a terminal", error);
  }
}

/** Shows a terminal in a new pane beside the focused one of a tab (sidebar "Split right", picker ⌘↵). */
export function showBeside(tabId: string, target: PaneTarget, direction: "right" | "down"): boolean {
  const layout = useTerminals.getState().layouts[tabId];
  if (!layout) return false;
  const existing = leaves(layout.root).find((leaf) => sameTarget(leaf.target, target));
  if (existing) { update(tabId, (current) => focus(current, existing.id)); return true; }
  const next = split(layout, layout.focused, direction, target);
  if (!next) return false;
  useTerminals.getState().setLayout(tabId, next);
  markSeen(target.computer, target.workspaceId, target.tabId);
  syncTab(tabId);
  return true;
}

/** The computer a new terminal goes to: the active terminal's, the sidebar's, or the first online one. */
export function preferredComputer(ctx: ShellContext, filter: string | null): string {
  if (ctx.activeTab?.computer) return ctx.activeTab.computer;
  if (filter) return filter;
  const computers = useComputersStore.getState().computers;
  return computers.find((computer) => computer.health === "online" && computer.kind !== "this-mac")?.slot ?? "primary";
}

export function update(tabId: string, change: (layout: PaneLayout) => PaneLayout | null): void {
  const layout = useTerminals.getState().layouts[tabId];
  if (!layout) return;
  const next = change(layout);
  if (next && next !== layout) {
    useTerminals.getState().setLayout(tabId, next);
    const leaf = focusedLeaf(next);
    if (leaf.id !== focusedLeaf(layout).id) markSeen(leaf.target.computer, leaf.target.workspaceId, leaf.target.tabId);
    syncTab(tabId);
  }
}

const MAX_PANES_NOTE = "A tab holds 16 panes.";

/** ⌘D / ⌘⇧D: a new terminal beside the focused one, on the same computer and folder. */
export async function splitPane(ctx: ShellContext, tabId: string, direction: "right" | "down", leafId?: string): Promise<void> {
  const layout = useTerminals.getState().layouts[tabId];
  if (!layout) return;
  const from = leafId ? leaves(layout.root).find((leaf) => leaf.id === leafId) : focusedLeaf(layout);
  if (!from) return;
  if (leaves(layout.root).length >= 16) { ctx.notify({ id: "terminal-split", tone: "info", title: "This tab is full", body: MAX_PANES_NOTE }); return; }
  if (from.target.computer === "figma") return;
  try {
    const target = await startTerminal(ctx.client, from.target.computer, from.target);
    const current = useTerminals.getState().layouts[tabId];
    const next = current && split(current, from.id, direction, target);
    if (next) { useTerminals.getState().setLayout(tabId, next); syncTab(tabId); }
  } catch (error: unknown) {
    failed(ctx, "Couldn't split the pane", error);
  }
}

/**
 * ⌘W and a pane's ×: ends the pane's terminal, asking first while a program runs. The pane
 * beside it takes focus; the last pane closes the tab.
 */
export async function closePane(ctx: ShellContext, tabId: string, leafId?: string): Promise<void> {
  const layout = useTerminals.getState().layouts[tabId];
  if (!layout) { ctx.closeTab(tabId); return; }
  const leaf = leafId ? leaves(layout.root).find((candidate) => candidate.id === leafId) : focusedLeaf(layout);
  if (!leaf) return;
  const fixture = Boolean(useWorkspace.getState().tabs.find((tab) => tab.id === tabId)?.params.fixture);
  // DESIGN FIXTURE panes ask the same question but never end anything.
  const facts = fixture ? (FIXTURE_FACTS[leaf.target.tabId] as TerminalFacts | undefined) : factsOf(leaf.target);
  // A live terminal always asks: ending it loses its shell and scrollback. ⌘⇧W hides the pane instead.
  if (isBusy(facts) || facts?.state === "live") {
    const ok = await askConfirm({
      title: `End ${facts?.name ?? "this terminal"}?`,
      body: isBusy(facts)
        ? "Its program is still running. Ending the terminal stops it."
        : `Its shell and scrollback end. ${hintKeys(TERMINAL_KEYS.hidePane)} hides the pane and keeps it running.`,
      confirm: "End terminal",
    });
    if (!ok) return;
  }
  if (!fixture && facts?.state !== "finished") {
    try {
      if (isLocal(leaf.target)) await localCall("local-terminal:kill", leaf.target.tabId);
      else await deleteTab(await computerBase(ctx.client, leaf.target.computer), leaf.target.workspaceId, leaf.target.tabId);
    } catch (error: unknown) {
      if (!(error instanceof TerminalApiError && error.code === "not_found")) { failed(ctx, "Couldn't end the terminal", error); return; }
    }
  }
  hidePane(ctx, tabId, leaf.id);
}

/** ⌘⇧W: takes the pane off the tab; its terminal keeps running (and stays in the sidebar). */
export function hidePane(ctx: Pick<ShellContext, "closeTab">, tabId: string, leafId?: string): void {
  const layout = useTerminals.getState().layouts[tabId];
  if (!layout) return;
  const next = removeLeaf(layout, leafId ?? layout.focused);
  if (!next) {
    useTerminals.getState().setLayout(tabId, null);
    ctx.closeTab(tabId);
    return;
  }
  useTerminals.getState().setLayout(tabId, next);
  syncTab(tabId);
}

export async function renamePane(ctx: ShellContext, target: PaneTarget, value: string): Promise<void> {
  const name = cleanName(value);
  const facts = factsOf(target);
  if (!name || !facts || name === facts.name) return;
  // Optimistic, kept only when the computer agrees.
  const before = facts.name;
  const setName = (next: string) => useTerminals.getState().setFacts((all) => {
    const current = all[facts.key];
    return current ? { ...all, [facts.key]: { ...current, name: next } } : all;
  });
  setName(name);
  if (isLocal(target)) {
    try { await renameLocal(target.tabId, name); }
    catch (error: unknown) { setName(before); failed(ctx, "Couldn't rename the terminal", error); }
    return;
  }
  try {
    const base = await computerBase(ctx.client, target.computer);
    if (facts.revision === undefined) await refreshNow(ctx.client, target.computer);
    let revision = factsOf(target)?.revision ?? 0;
    try {
      revision = (await renameTab(base, target.workspaceId, target.tabId, name, revision)).revision;
    } catch (error: unknown) {
      if (!(error instanceof TerminalApiError && error.code === "conflict")) throw error;
      await refreshNow(ctx.client, target.computer);
      revision = (await renameTab(base, target.workspaceId, target.tabId, name, factsOf(target)?.revision ?? 0)).revision;
    }
    useTerminals.getState().setFacts((all) => {
      const current = all[facts.key];
      return current ? { ...all, [facts.key]: { ...current, revision } } : all;
    });
  } catch (error: unknown) {
    setName(before);
    failed(ctx, "Couldn't rename the terminal", error);
  }
}

export const paneActions = {
  focusDirection: (tabId: string, direction: Direction) => update(tabId, (layout) => focusDirection(layout, direction)),
  swap: (tabId: string, direction: Direction) => update(tabId, (layout) => swapDirection(layout, direction)),
  resize: (tabId: string, direction: Direction) => update(tabId, (layout) => resize(layout, direction)),
  cycle: (tabId: string, delta: 1 | -1) => update(tabId, (layout) => focusCycle(layout, delta)),
  zoom: (tabId: string) => update(tabId, toggleZoom),
  focus: (tabId: string, leafId: string) => update(tabId, (layout) => focus(layout, leafId)),
  /** Shows another terminal in the focused pane (picker ⌘↵ splits instead). */
  show: (tabId: string, target: PaneTarget) => update(tabId, (layout) => retarget(layout, layout.focused, target)),
};
