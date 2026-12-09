import type { ReactElement, KeyboardEvent } from "react";
import { useRegistry } from "../registry/create-registry.js";
import { buildRowMenu, sidebarRowMenus } from "../registry/registries.js";
import { rowMenuContext, rowMenuToSections } from "./menu-model.js";
import type { SidebarRow } from "../model/session-tree.js";
import { ContextMenu } from "./Menu.js";

/** Right-click, ⇧F10 and the context-menu key open the row's registered menu. */
export function RegistryRowMenu({ row, isFlagOn, children }: { row: SidebarRow; isFlagOn: (flag: string) => boolean; children: ReactElement<{ onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void }> }) {
  const entries = useRegistry(sidebarRowMenus);
  const ctx = rowMenuContext(row);
  if (!ctx) return children;
  const sections = rowMenuToSections(buildRowMenu(ctx, entries, isFlagOn), ctx);
  // The row is a component that forwards only its own props, so the menu's trigger props (onContextMenu, ref)
  // land on a layout-neutral wrapper; right-click and ⇧F10 on the row bubble to it.
  return <ContextMenu sections={sections} label={`${ctx.rowKind} actions`}><div className="st-row-menu-trigger" style={{ display: "contents" }}>{children}</div></ContextMenu>;
}
