import { useCallback, useEffect, useEffectEvent, useState, type ReactElement, type KeyboardEvent } from "react";
import { useRegistry } from "../registry/create-registry.js";
import { buildRowMenu, rowMenuCandidates, sidebarRowMenus, type RowMenuContext, type SidebarRowMenuItem } from "../registry/registries.js";
import { rowMenuContext, rowMenuToSections, type RowFolderLookup } from "./menu-model.js";
import type { SidebarRow } from "../model/session-tree.js";
import { ContextMenu } from "./Menu.js";
import type { SidebarSpaceActions } from "./sidebar-space-actions.js";

const NONE: ReadonlySet<string> = new Set();

/**
 * The `resolve` answers for one open of one row (WS-4 L10.2): each open asks its `resolve` items once with the row's
 * context; closing or a row change aborts and discards; the next open asks again. Only true answers are kept.
 */
function useResolvedRowItems(ctx: RowMenuContext | null, candidates: readonly SidebarRowMenuItem[], open: number | null): ReadonlySet<string> {
  const rowKey = ctx ? JSON.stringify([ctx.rowKind, ctx.computerId, ctx.id, ctx.incarnation]) : null;
  const askKey = open !== null && rowKey ? `${open}|${rowKey}` : null;
  const [answers, setAnswers] = useState<{ key: string; ids: ReadonlySet<string> } | null>(null);
  // The latest row context and items, read when the open starts (the context object is rebuilt every render).
  const ask = useEffectEvent((key: string, signal: AbortSignal) => {
    if (!ctx) return;
    for (const item of candidates) {
      if (!item.resolve) continue;
      const resolve = item.resolve;
      Promise.resolve().then(() => resolve(ctx, signal)).then(
        (visible) => {
          if (!visible || signal.aborted) return;
          setAnswers((previous) => ({ key, ids: new Set([...(previous?.key === key ? previous.ids : []), item.id]) }));
        },
        (error: unknown) => {
          if (!signal.aborted) console.warn("[studio] row menu item check failed:", item.id, error instanceof Error ? error.name : "UnknownError");
        },
      );
    }
  });
  useEffect(() => {
    if (!askKey) return;
    const controller = new AbortController();
    ask(askKey, controller.signal);
    return () => controller.abort();
  }, [askKey]);
  return askKey && answers?.key === askKey ? answers.ids : NONE;
}

/** Which open of the menu this is (null while closed), so a reopen never reuses the last open's answers. */
function useMenuOpenCount(): [number | null, (next: boolean) => void] {
  const [state, setState] = useState({ open: false, count: 0 });
  const onOpenChange = useCallback((next: boolean) => setState((current) => ({ open: next, count: current.count + (next ? 1 : 0) })), []);
  return [state.open ? state.count : null, onOpenChange];
}

/**
 * Right-click, ⇧F10 and the context-menu key open the row's registered menu. `folderFor` (the host's sidebar sources)
 * gives project and folder group headers their folder, so folder rows get a menu (ENG-767 Share…).
 */
export function RegistryRowMenu({ row, isFlagOn, folderFor, spaceActions, children }: { row: SidebarRow; isFlagOn: (flag: string) => boolean; folderFor?: RowFolderLookup; spaceActions?: SidebarSpaceActions; children: ReactElement<{ onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void }> }) {
  const entries = useRegistry(sidebarRowMenus);
  const [open, onOpenChange] = useMenuOpenCount();
  const ctx = rowMenuContext(row, { folderFor });
  const resolved = useResolvedRowItems(ctx, ctx ? rowMenuCandidates(ctx, entries, isFlagOn) : [], open);
  if (!ctx) return children;
  const sections = [...rowMenuToSections(buildRowMenu(ctx, entries, isFlagOn, resolved), ctx), ...(spaceActions?.sections(row) ?? [])];
  // The row is a component that forwards only its own props, so the menu's trigger props (onContextMenu, ref)
  // land on a layout-neutral wrapper; right-click and ⇧F10 on the row bubble to it.
  return <ContextMenu sections={sections} label={`${ctx.rowKind} actions`} onOpenChange={onOpenChange}><div className="st-row-menu-trigger" style={{ display: "contents" }}>{children}</div></ContextMenu>;
}
