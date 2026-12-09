import { registry } from "@/platform/registry";
import type { RailItem } from "@/platform/build-registry";
import { useWorkspace } from "@/platform/workspace";
import { GlyphIcon } from "@matrix-os/studio-ui";

/** Studio/Rail (3059:17191): 40px column of 32px destinations; Settings sits at the bottom. */
export function Rail() {
  const active = useWorkspace((state) => state.rail);
  const top = registry.rail.filter((item) => item.position === "top");
  const bottom = registry.rail.filter((item) => item.position === "bottom");
  return (
    <nav aria-label="Destinations" className="flex h-full w-10 shrink-0 flex-col items-center gap-1 px-1 pt-1.5 pb-2">
      {top.map((item) => <RailButton key={item.featureId} item={item} active={active === item.featureId} />)}
      <div className="min-h-0 flex-1" />
      {bottom.map((item) => <RailButton key={item.featureId} item={item} active={active === item.featureId} />)}
    </nav>
  );
}

function RailButton({ item, active }: { item: RailItem; active: boolean }) {
  const setRail = useWorkspace((state) => state.setRail);
  const badge = item.useBadge?.() ?? false;
  return (
    <button
      type="button"
      aria-label={item.label}
      title={item.label}
      aria-current={active ? "page" : undefined}
      onClick={() => setRail(item.featureId)}
      className={`relative flex size-8 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors duration-100 hover:bg-sidebar-hover hover:text-text-primary ${active ? "bg-sidebar-selected" : ""}`}
    >
      <GlyphIcon glyph={item.icon} size={16} />
      {badge ? (
        <span aria-hidden className="absolute top-[5px] right-[4px] size-[7px] rounded-full bg-status-needs-you outline-[1.5px] outline-surface-chrome outline-solid" />
      ) : null}
    </button>
  );
}
