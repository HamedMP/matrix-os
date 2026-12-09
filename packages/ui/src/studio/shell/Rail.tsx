import type { LucideIcon } from "lucide-react";
import { useRegistry } from "../registry/create-registry.js";
import { railItems, visibleEntries, type RailItem } from "../registry/registries.js";

export interface RailButtonProps {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  badge?: boolean;
  onClick?: () => void;
  shortcut?: string;
}

/** Figma Rail button `3031:26` (default, hover, active; badge none/dot). */
export function RailButton({ icon: Icon, label, active, badge, onClick, shortcut }: RailButtonProps) {
  return (
    <button type="button" data-studio-nav="" className="st-rail-btn" aria-label={badge ? `${label}, needs you` : label} title={shortcut ? `${label} (${shortcut})` : label} aria-current={active ? "page" : undefined} onClick={onClick}>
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
}

/** Figma Rail `3059:17188`. Fixed order; items whose owner flag is off are hidden (R7). Settings sits at the bottom. */
export function Rail({ activeId, onSelect, isFlagOn, only }: RailProps) {
  const items = visibleEntries(useRegistry(railItems), isFlagOn).filter((item) => !only || only.includes(item.id));
  const top = items.filter((item) => item.id !== "settings");
  const settings = items.find((item) => item.id === "settings");
  return (
    <nav className="st-rail" aria-label="Studio">
      {top.map((item) => <RegisteredRailButton key={item.id} item={item} active={item.id === activeId} onSelect={onSelect} />)}
      <span className="st-rail-spacer" />
      {settings ? <RegisteredRailButton item={settings} active={activeId === "settings"} onSelect={onSelect} /> : null}
    </nav>
  );
}
