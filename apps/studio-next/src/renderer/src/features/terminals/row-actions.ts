import type { ShellContext } from "@/platform/feature";
import { useWorkspace } from "@/platform/workspace";
import { askConfirm } from "@/shell/confirm";
import { failed, hidePane, isTerminalTab, layoutOf, openTerminal, showBeside } from "./actions";
import { deleteTab, listDirectory, listWorkspaces, reorderTabs, TerminalApiError } from "./api";
import { computerBase, refreshNow } from "./events";
import { leaves, sameTarget, type PaneTarget } from "./layout";
import { isLocal, localCall } from "./local";
import { factsKey, isBusy } from "./model";
import { useTerminals } from "./store";

/**
 * What a terminal row in the Studio sidebar can do (Figma menu 3032:316 and Herdr's drag to
 * reorder). Rows carry the facts key `${computer}|${workspaceId}:${tabId}`.
 */

const KEY = /^([^|]{1,80})\|(?:(tws_[0-9a-f]{32}):(tt_[0-9a-f]{32})|local:([A-Za-z0-9][A-Za-z0-9._/-]{0,96}))$/;

/** The terminal a sidebar row id names (a computer's `tws_…:tt_…` or This Mac's `local:t7`), else null. */
export function rowTarget(rowId: string): PaneTarget | null {
  const match = KEY.exec(rowId);
  if (!match) return null;
  return match[4] ? { computer: match[1]!, workspaceId: "local", tabId: match[4] } : { computer: match[1]!, workspaceId: match[2]!, tabId: match[3]! };
}

const factsOf = (target: PaneTarget) => useTerminals.getState().facts[factsKey(target.computer, target.workspaceId, target.tabId)];

/** "Split right": beside the focused pane of the open terminal tab, or a tab of its own. */
export function splitWithRow(ctx: ShellContext, target: PaneTarget): void {
  const active = ctx.activeTab;
  if (isTerminalTab(active) && layoutOf(active) && showBeside(active.id, target, "right")) return;
  openTerminal(ctx, target);
}

/** Opens the terminal and starts renaming its pane in place (F2). */
export function renameRow(ctx: ShellContext, target: PaneTarget): void {
  openTerminal(ctx, target);
  const { layouts } = useTerminals.getState();
  const tabId = useWorkspace.getState().activeTabId;
  const layout = tabId ? layouts[tabId] : undefined;
  const leaf = layout ? leaves(layout.root).find((candidate) => sameTarget(candidate.target, target)) : undefined;
  // A new tab builds its layout on mount; rename starts on the next frame.
  if (leaf) useTerminals.setState({ renaming: leaf.id });
  else requestAnimationFrame(() => {
    const next = useWorkspace.getState().activeTabId;
    const after = next ? useTerminals.getState().layouts[next] : undefined;
    const found = after ? leaves(after.root).find((candidate) => sameTarget(candidate.target, target)) : undefined;
    if (found) useTerminals.setState({ renaming: found.id });
  });
}

/** Copies the terminal's Herdr address (`main/3`), the one `matrix shell connect` takes. */
export async function copyRowAddress(ctx: ShellContext, target: PaneTarget): Promise<void> {
  try {
    if (isLocal(target)) {
      await navigator.clipboard.writeText(target.tabId);
      ctx.notify({ id: "terminal-address", tone: "success", title: "Address copied", body: target.tabId });
      return;
    }
    const entries = await listDirectory(await computerBase(ctx.client, target.computer));
    const entry = entries.find((candidate) => candidate.ref.workspaceId === target.workspaceId && candidate.ref.tabId === target.tabId);
    if (!entry) throw new TerminalApiError(404, "not_found");
    await navigator.clipboard.writeText(entry.localAddress);
    ctx.notify({ id: "terminal-address", tone: "success", title: "Address copied", body: entry.localAddress });
  } catch (error: unknown) {
    failed(ctx, "Couldn't copy the address", error);
  }
}

/** "Close terminal": ends it (asking first while a program runs) and takes it off every tab. */
export async function endRow(ctx: ShellContext, target: PaneTarget): Promise<void> {
  const facts = factsOf(target);
  if (isBusy(facts)) {
    const ok = await askConfirm({ title: `End ${facts?.name ?? "this terminal"}?`, body: "Its program is still running. Ending the terminal stops it.", confirm: "End terminal" });
    if (!ok) return;
  }
  if (facts?.state !== "finished") {
    try {
      if (isLocal(target)) await localCall("local-terminal:kill", target.tabId);
      else await deleteTab(await computerBase(ctx.client, target.computer), target.workspaceId, target.tabId);
    } catch (error: unknown) {
      if (!(error instanceof TerminalApiError && error.code === "not_found")) { failed(ctx, "Couldn't end the terminal", error); return; }
    }
  }
  const { layouts } = useTerminals.getState();
  for (const [tabId, layout] of Object.entries(layouts)) {
    const leaf = leaves(layout.root).find((candidate) => sameTarget(candidate.target, target));
    if (leaf) hidePane(ctx, tabId, leaf.id);
  }
}

/** Drag-to-reorder only moves terminals within one workspace (the gateway keeps order per workspace). */
export function canReorder(dragId: string, overId: string): boolean {
  const from = rowTarget(dragId);
  const to = rowTarget(overId);
  return Boolean(from && to && !isLocal(from) && from.computer === to.computer && from.workspaceId === to.workspaceId && from.tabId !== to.tabId);
}

/** The new tab order with `moved` placed before `before` (or after it, when moving down). */
export function reorderedIds(order: readonly string[], moved: string, before: string): string[] {
  const from = order.indexOf(moved);
  const to = order.indexOf(before);
  if (from < 0 || to < 0 || from === to) return [...order];
  const next = order.filter((id) => id !== moved);
  next.splice(next.indexOf(before) + (from < to ? 1 : 0), 0, moved);
  return next;
}

/** Drops a terminal row on another: writes the workspace's order on the computer (revision-guarded). */
export async function reorderRow(ctx: ShellContext, dragId: string, overId: string): Promise<void> {
  const from = rowTarget(dragId);
  const to = rowTarget(overId);
  if (!from || !to || !canReorder(dragId, overId)) return;
  try {
    const base = await computerBase(ctx.client, from.computer);
    const workspace = (await listWorkspaces(base)).find((candidate) => candidate.id === from.workspaceId);
    if (!workspace) throw new TerminalApiError(404, "not_found");
    const order = [...workspace.tabs].sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9)).map((tab) => tab.id);
    // Optimistic: the sidebar sorts by order, so it moves at once and settles on the reply.
    const next = reorderedIds(order, from.tabId, to.tabId);
    useTerminals.getState().setFacts((all) => {
      const copy = { ...all };
      next.forEach((tabId, index) => {
        const key = factsKey(from.computer, from.workspaceId, tabId);
        if (copy[key]) copy[key] = { ...copy[key]!, order: index };
      });
      return copy;
    });
    await reorderTabs(base, from.workspaceId, next, workspace.revision ?? 0);
  } catch (error: unknown) {
    failed(ctx, "Couldn't move the terminal", error);
  } finally {
    await refreshNow(ctx.client, from.computer);
  }
}
