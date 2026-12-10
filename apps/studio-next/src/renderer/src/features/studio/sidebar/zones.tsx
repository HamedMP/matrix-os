import { ListFilter } from "lucide-react";
import type { MouseEvent } from "react";
import { useWorkspace } from "@/platform/workspace";
import { cx, Icon } from "@matrix-os/studio-ui";
import { SCOPE_KIND } from "./actions";
import { useSidebarConfig, type GroupBy } from "./config";
import { GROUP_LABEL } from "./menus";
import { ScopeTabLead, scopeOfTab } from "./ScopeSurface";

/**
 * The 97.2 sidebar zones around the live list: the lens switch (Space · Project · Computer · Status,
 * with the Group by menu beside it) and Pinned (the pinned scopes, same as the pinned tabs).
 */

const LENSES: readonly GroupBy[] = ["space", "project", "computer", "status"];

export function LensBar({ onMenu }: { onMenu(event: MouseEvent): void }) {
  const groupBy = useSidebarConfig((state) => state.config.groupBy);
  return (
    <div className="flex h-8 shrink-0 items-center gap-0.5 pt-0.5">
      <div role="radiogroup" aria-label="Group by" className="flex min-w-0 flex-1 items-center">
        {LENSES.map((lens) => (
          <button
            key={lens}
            type="button"
            role="radio"
            aria-checked={groupBy === lens}
            onClick={() => useSidebarConfig.getState().patch({ groupBy: lens })}
            className={cx(
              "type-small h-6 rounded-sm border px-[5px] whitespace-nowrap transition-colors duration-100",
              groupBy === lens ? "border-border-default bg-surface-base text-text-primary" : "border-transparent text-text-muted hover:text-text-primary",
            )}
          >
            {GROUP_LABEL[lens]}
          </button>
        ))}
      </div>
      <button
        type="button"
        aria-label="Group by and then by"
        title="Group by"
        onClick={onMenu}
        className="flex size-6 shrink-0 items-center justify-center rounded-sm border border-border-default bg-surface-base text-text-muted hover:text-text-primary"
      >
        <Icon icon={ListFilter} size={13} />
      </button>
    </div>
  );
}

const KIND_NOTE = { space: "space", computer: "computer", project: "project", folder: "folder" } as const;

/** Pinned scopes (97.2 "Pinned"): the pinned scope tabs, one click away from any lens. */
export function PinnedZone() {
  const tabs = useWorkspace((state) => state.tabs);
  const activeTabId = useWorkspace((state) => state.activeTabId);
  const pinned = tabs.filter((tab) => tab.kind === SCOPE_KIND && tab.params.pinned === true);
  if (!pinned.length) return null;
  return (
    <div className="flex shrink-0 flex-col gap-px pb-1">
      <div className="type-caption flex h-6 items-end px-2 pb-1 text-text-faint">Pinned</div>
      {pinned.map((tab) => {
        const scope = scopeOfTab(tab);
        return (
          <button
            key={tab.id}
            type="button"
            aria-current={tab.id === activeTabId || undefined}
            onClick={() => useWorkspace.getState().activateTab(tab.id)}
            className={cx("flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left", tab.id === activeTabId ? "bg-sidebar-selected" : "hover:bg-sidebar-hover")}
          >
            <ScopeTabLead tab={tab} />
            <span className="type-body min-w-0 truncate text-text-primary">{tab.title}</span>
            {scope ? <span className="type-small shrink-0 text-text-faint">{KIND_NOTE[scope.kind]}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
