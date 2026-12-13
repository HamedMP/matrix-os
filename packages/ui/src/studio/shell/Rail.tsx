import { useLibrary } from "./LibraryContext.js";
import type { ComponentPropsWithRef } from "react";
import type { LucideIcon } from "lucide-react";
import { DEFAULT_STUDIO_RAIL_PREFS } from "@matrix-os/contracts/studio";
import { useRegistry } from "../registry/create-registry.js";
import { railItems, visibleEntries, type RailItem } from "../registry/registries.js";
import { moveRailItem, railLayout, resetRail, setRailItemPinned } from "../model/rail-layout.js";
import { RailCustomizePanel, RailCustomizePopover } from "./RailCustomize.js";
import type { RailCustomizeController } from "./rail-preferences.js";

export interface RailButtonProps extends Omit<ComponentPropsWithRef<"button">, "children" | "onClick"> {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  badge?: boolean;
  onClick?: () => void;
  shortcut?: string;
}

/** Figma Rail button `3031:26` (default, hover, active; badge none/dot). */
export function RailButton({ icon: Icon, label, active, badge, onClick, shortcut, ...rest }: RailButtonProps) {
  return (
    <button {...rest} type="button" data-studio-nav="" className="st-rail-btn" aria-label={badge ? `${label}, needs you` : label} title={shortcut ? `${label} (${shortcut})` : label} aria-current={active ? "page" : undefined} onClick={onClick}>
      <Icon aria-hidden strokeWidth={1.75} />
      {badge ? <span className="st-rail-badge" aria-hidden /> : null}
    </button>
  );
}

function RegisteredRailButton({ item, active, onSelect }: { item: RailItem; active: boolean; onSelect: (id: string) => void }) {
  const count = item.useBadge?.() ?? 0;
  return <RailButton icon={item.icon} label={item.label} active={active} badge={count > 0} shortcut={item.shortcut} onClick={() => { item.onSelect?.(); onSelect(item.id); }} />;
}

export interface RailProps {
  activeId: string;
  onSelect: (id: string) => void;
  isFlagOn: (flag: string) => boolean;
  /** Show only these items (e.g. signed out, where the others need an account). */
  only?: readonly string[];
  /** The signed-in owner's rail (D66). Without it the rail shows the defaults and More opens nothing. */
  customize?: RailCustomizeController | null;
}

/**
 * Figma Rail `3059:17188`. Default order R7; the owner's order and pins apply on top (D66, Figma
 * section 91). Items whose owner flag is off are hidden. Studio and More stay at the top, Settings
 * at the bottom.
 */
export function Rail({ activeId, onSelect: select, isFlagOn, only, customize }: RailProps) {
  const lib = useLibrary();
  if (lib?.appsVisible) activeId = "apps";
  else if (activeId === "apps" && lib?.isAppsTab) activeId = "studio";
  function onSelect(id: string) {
    select(id);
    if (id === "studio" && lib?.appsVisible) lib.returnFromApps();
    if (id === "apps" && lib) {
      const apps = lib.top.find(tab => lib.isAppsTab?.(tab.id));
      if (apps) lib.onActivate(apps.id);
      else lib.show(null);
    }
  }
  const items = visibleEntries(useRegistry(railItems), isFlagOn).filter((item) => !only || only.includes(item.id));
  const layout = railLayout(items, customize?.prefs ?? DEFAULT_STUDIO_RAIL_PREFS);
  const studio = items.find((item) => item.id === "studio");
  // Figma 3e.5: an active item that is not on the rail (Tasks, hidden by default) lights More, where it lives.
  const lit = layout.unpinned.some((item) => item.id === activeId) ? "more" : activeId;
  return (
    <nav className="st-rail" aria-label="Studio">
      {layout.rail.map((item) => (item.id === "more" && customize ? (
        <RailCustomizePopover key={item.id} trigger={<RailButton icon={item.icon} label={item.label} shortcut={item.shortcut} active={lit === "more"} />}>
          <RailCustomizePanel
            layout={layout}
            studio={studio}
            ready={customize.ready}
            error={customize.error}
            onPin={(id, pinned) => customize.edit((current) => setRailItemPinned(items, current, id, pinned))}
            onMove={(id, toIndex) => customize.edit((current) => moveRailItem(items, current, id, toIndex))}
            onReset={() => customize.edit(() => resetRail())}
            onDismissError={customize.dismissError}
          />
        </RailCustomizePopover>
      ) : <RegisteredRailButton key={item.id} item={item} active={item.id === lit} onSelect={onSelect} />))}
      <span className="st-rail-spacer" />
      {layout.settings ? <RegisteredRailButton item={layout.settings} active={activeId === "settings"} onSelect={onSelect} /> : null}
    </nav>
  );
}

/**
 * Whether a rail item is on the rail for this owner (pinned, or shown by default and not unpinned), with the same
 * derivation as the Rail. Hosts pass it to useFollowTabRail, so a tab whose home rail is not on it lights More.
 */
export function useRailItemOnRail(isFlagOn: (flag: string) => boolean, prefs: RailCustomizeController["prefs"] | null | undefined): (railId: string) => boolean {
  const layout = railLayout(visibleEntries(useRegistry(railItems), isFlagOn), prefs ?? DEFAULT_STUDIO_RAIL_PREFS);
  const onRail = new Set([...layout.rail.map((item) => item.id), ...(layout.settings ? [layout.settings.id] : [])]);
  return (railId) => onRail.has(railId);
}
