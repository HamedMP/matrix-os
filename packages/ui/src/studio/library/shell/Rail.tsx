import { DEFAULT_STUDIO_RAIL_PREFS } from "@matrix-os/contracts/studio";
import { useRegistry } from "../../registry/create-registry";
import { railItems, visibleEntries, type RailItem } from "../../registry/registries";
import { railLayout } from "../../model/rail-layout";
import { useLibrary } from "../../shell/LibraryContext";
import type { RailCustomizeController } from "../../shell/rail-preferences";
import { Icon, Menu } from "../ui";

function RailEntry({ item, selected, run }: { item: RailItem; selected: boolean; run: (item: RailItem) => void }) {
  const count = item.useBadge?.() ?? 0;
  return <Icon size="md" icon={item.icon} label={count ? `${item.label}, needs you` : item.label}
    aria-current={selected ? "page" : undefined} data-notification={count > 0 || undefined}
    title={item.shortcut ? `${item.label} (${item.shortcut})` : item.label}
    action={() => run(item)} />;
}

export function LibraryRail({ activeId, onSelect, isFlagOn, customize }: {
  activeId: string; onSelect: (id: string) => void; isFlagOn: (flag: string) => boolean;
  customize?: RailCustomizeController | null;
}) {
  const library = useLibrary();
  const items = visibleEntries(useRegistry(railItems), isFlagOn).filter(item => item.id !== "agents");
  const layout = railLayout(items, customize?.prefs ?? DEFAULT_STUDIO_RAIL_PREFS);
  const lit = layout.unpinned.some(item => item.id === activeId) ? "more" : activeId;
  function run(item: RailItem) {
    item.onSelect?.();
    onSelect(item.id);
    if (item.id === "studio" && library?.appsVisible) library.returnFromApps();
  }
  return <nav className="st-lib-rail-items" aria-label="Studio">
    {layout.rail.map(item => item.id === "more" ? <Menu key={item.id} label={item.label}
      trigger={<Icon size="md" icon={item.icon} label={item.label} aria-current={lit === item.id ? "page" : undefined} />}
      sections={[{ id: "more", items: layout.unpinned.map(entry => ({ id: entry.id, label: entry.label, icon: entry.icon, onSelect: () => run(entry) })) }]} />
      : <RailEntry key={item.id} item={item} selected={lit === item.id} run={run} />)}
    <span className="st-lib-spacer" />
    {layout.settings && <RailEntry item={layout.settings} selected={activeId === layout.settings.id} run={run} />}
  </nav>;
}
