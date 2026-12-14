"use client";

import { useEffect, useEffectEvent, useRef, useState, type ReactElement } from "react";
import type { SidebarRow } from "../../model/session-tree";
import { useRegistry } from "../../registry/create-registry";
import { buildRowMenu, rowMenuCandidates, sidebarRowMenus } from "../../registry/registries";
import type { MenuSection } from "../../shell/Menu";
import { rowMenuContext, rowMenuToSections, type RowFolderLookup } from "../../shell/menu-model";
import { ContextMenu } from "../ui";

const NONE: ReadonlySet<string> = new Set();

export function LibrarySessionRowMenu({ row, flags, folderFor, sections = [], children, revealWorkspace }: {
  row: SidebarRow; flags: (flag: string) => boolean; folderFor?: RowFolderLookup;
  sections?: readonly MenuSection[]; children: ReactElement; revealWorkspace?: () => void;
}) {
  const entries = useRegistry(sidebarRowMenus);
  const ctx = rowMenuContext(row, { folderFor });
  const sequence = useRef(0);
  const [open, setOpen] = useState<number | null>(null);
  const [resolved, setResolved] = useState<{ key: string; ids: ReadonlySet<string> }>();
  const request = open === null || !ctx ? null : JSON.stringify([open, ctx.rowKind, ctx.computerId, ctx.id, ctx.incarnation]);
  const resolve = useEffectEvent((key: string, signal: AbortSignal) => {
    if (!ctx) return;
    for (const { id, resolve } of rowMenuCandidates(ctx, entries, flags)) {
      if (!resolve) continue;
      void Promise.resolve().then(() => resolve(ctx, signal)).then(visible => {
        if (signal.aborted || !visible) return;
        setResolved(previous => ({ key, ids: new Set([...(previous?.key === key ? previous.ids : []), id]) }));
      }, (error: unknown) => {
        if (!signal.aborted) console.warn("[studio] Session action check failed", id, error instanceof Error ? error.name : "UnknownError");
      });
    }
  });
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    resolve(request, controller.signal);
    return () => controller.abort();
  }, [request]);
  const available = resolved && resolved.key === request ? resolved.ids : NONE;
  const registered = ctx ? rowMenuToSections(buildRowMenu(ctx, entries, flags, available), ctx) : [];
  const items = [
    ...registered.map(section => ({ ...section, items: section.items.map(item => {
      if (!revealWorkspace || (item.id !== "session.open" && item.id !== "session.open-side")) return item;
      return { ...item, onSelect: () => { revealWorkspace(); item.onSelect(); } };
    }) })),
    ...sections,
  ];
  if (!items.length && (!ctx || !rowMenuCandidates(ctx, entries, flags).some(item => item.resolve))) return children;
  return <ContextMenu sections={items} label={`${ctx?.rowKind ?? "Session"} actions`} onOpenChange={next => {
    setOpen(next ? ++sequence.current : null);
    if (!next) setResolved(undefined);
  }}><div className="st-lib-menu-trigger">{children}</div></ContextMenu>;
}
