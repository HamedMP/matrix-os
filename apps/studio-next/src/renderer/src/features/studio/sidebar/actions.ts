import type { ShellContext } from "@/platform/feature";
import { useWorkspace } from "@/platform/workspace";
import { failed, openTerminal, renamePane, startTerminal } from "@/features/terminals/actions";
import { copyRowAddress, endRow, splitWithRow } from "@/features/terminals/row-actions";
import { useAgentsView } from "@/features/agents/store";
import type { ItemRef, SplitRef } from "./assemble";
import type { SbItem, SbSpace, SbSplit, Scope } from "./model";
import { moveToSpace, useLocalSpaces } from "./spaces";

/**
 * What sidebar rows do: open, rename in place, copy the id, close, move to a space, start a
 * terminal in a space, open a scope in its own tab. Fixture rows (no `ref`) do nothing.
 */

export const SCOPE_KIND = "studio-scope";

const refOf = (item: SbItem): ItemRef | null => (item.ref && typeof item.ref === "object" ? (item.ref as ItemRef) : null);

/** The terminal a row stands for (a terminal, or an agent with a live terminal). */
export function targetOf(item: SbItem) {
  const ref = refOf(item);
  if (ref?.type === "terminal") return ref.target;
  if (ref?.type === "agent") return ref.target;
  return null;
}

export function openItem(ctx: ShellContext, item: SbItem): void {
  const ref = refOf(item);
  if (!ref) return;
  if (ref.type === "chat") { ref.row.open(ctx); return; }
  const target = targetOf(item);
  if (target) { openTerminal(ctx, target); return; }
  // An agent with no terminal here: its card on Agents · Running.
  useAgentsView.getState().setTab("running");
  ctx.setRail("agents");
}

export function openSplit(split: SbSplit): void {
  const ref = split.ref as SplitRef | undefined;
  if (ref?.type === "split") useWorkspace.getState().activateTab(ref.shellTabId);
}

/** True when the row can be renamed in place (terminals and agent terminals; chats use their own dialog). */
export const canRename = (item: SbItem): boolean => targetOf(item) !== null;

export async function renameItem(ctx: ShellContext, item: SbItem, value: string): Promise<void> {
  const target = targetOf(item);
  if (target) await renamePane(ctx, target, value);
}

/** Copies the row's id: a terminal's address (`main/3`, what `matrix shell connect` takes), an agent's node id, a chat's id. */
export async function copyItemId(ctx: ShellContext, item: SbItem): Promise<void> {
  const ref = refOf(item);
  if (!ref) return;
  if (ref.type === "terminal") { await copyRowAddress(ctx, ref.target); return; }
  const id = ref.type === "agent" ? ref.node.id : ref.row.id.replace(/^chat:/, "");
  try {
    await navigator.clipboard.writeText(id);
    ctx.notify({ id: "sidebar-copy-id", tone: "success", title: "ID copied", body: id });
  } catch (error: unknown) {
    failed(ctx, "Couldn't copy the ID", error);
  }
}

export const shortId = (item: SbItem): string => {
  const ref = refOf(item);
  if (ref?.type === "terminal" || ref?.type === "agent") return (ref.type === "agent" ? ref.node.id : ref.target.tabId).replace(/^(tt_|node_)/, "").slice(0, 4);
  return item.key.replace(/^chat:(chat_)?/, "").slice(0, 4);
};

export async function closeItem(ctx: ShellContext, item: SbItem): Promise<void> {
  const target = targetOf(item);
  if (target) await endRow(ctx, target);
}

export function splitItem(ctx: ShellContext, item: SbItem): void {
  const target = targetOf(item);
  if (target) splitWithRow(ctx, target);
}

export function moveItem(item: SbItem, spaceId: string | null): void {
  useLocalSpaces.getState().apply((doc) => moveToSpace(doc, item.key, spaceId));
}

/** A new terminal in a space: its project's folder for a repo space; a local space keeps it after start. */
export async function newTerminalIn(ctx: ShellContext, space: SbSpace, project: { id: string; cwd: string } | null): Promise<void> {
  try {
    const target = await startTerminal(ctx.client, space.computer, undefined, project ?? undefined);
    if (space.local) useLocalSpaces.getState().apply((doc) => moveToSpace(doc, `${target.computer}|${target.workspaceId}:${target.tabId}`, space.id));
    openTerminal(ctx, target);
  } catch (error: unknown) {
    failed(ctx, "Couldn't start a terminal", error);
  }
}

const SAFE = /[^A-Za-z0-9._-]/g;

/** The tab id of a scope: opening it again focuses the same tab. */
export function scopeTabId(scope: Scope): string {
  return `scope-${scope.kind}-${scope.id.replace(SAFE, "_")}`.slice(0, 128);
}

/** Opens a space, computer, project or folder in its own tab (95.11); pinned tabs sit at the left (95.12). */
export function openScope(ctx: ShellContext, scope: Scope, title: string, computer: string | null, pinned = false, color?: string): void {
  const id = scopeTabId(scope);
  const existing = useWorkspace.getState().tabs.find((tab) => tab.id === id);
  if (existing && pinned && existing.params.pinned !== true) useWorkspace.getState().updateTab(id, { params: { ...existing.params, pinned: true } });
  ctx.openTab({ id, kind: SCOPE_KIND, title: title.slice(0, 120), computer, params: { scope: scope.kind, scopeId: scope.id, pinned, ...(color ? { color } : {}) } });
}

export function setTabPinned(tabId: string, pinned: boolean): void {
  const tab = useWorkspace.getState().tabs.find((candidate) => candidate.id === tabId);
  if (tab) useWorkspace.getState().updateTab(tabId, { params: { ...tab.params, pinned } });
}
