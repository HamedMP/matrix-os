import { GripVertical, Lock } from "lucide-react";
import { useRef, useState } from "react";
import type { RailItem } from "@/platform/build-registry";
import { isPinned, LOCKED, orderedTop, useRailPrefs, visibleRail } from "@/platform/rail-prefs";
import { registry } from "@/platform/registry";
import { useWorkspace } from "@/platform/workspace";
import { cx, GlyphIcon, Icon, Popover, Switch } from "@matrix-os/studio-ui";

/**
 * Studio/Rail (3059:17191): 40px column of 32px destinations; Settings sits at the bottom.
 * More opens Customize the rail (Figma 91 `3453:239320`): pin, unpin and reorder destinations.
 */
export function Rail() {
  const active = useWorkspace((state) => state.rail);
  const order = useRailPrefs((state) => state.order);
  const pinned = useRailPrefs((state) => state.pinned);
  const { top, more, bottom } = visibleRail(registry.rail, { order, pinned });
  return (
    <nav aria-label="Destinations" className="flex h-full w-10 shrink-0 flex-col items-center gap-1 px-1 pt-1.5 pb-2">
      {top.map((item) => <RailButton key={item.featureId} item={item} active={active === item.featureId} />)}
      {more ? <MoreButton item={more} /> : null}
      <div className="min-h-0 flex-1" />
      {bottom.map((item) => <RailButton key={item.featureId} item={item} active={active === item.featureId} />)}
    </nav>
  );
}

const BUTTON = "relative flex size-8 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors duration-100 hover:bg-sidebar-hover hover:text-text-primary";

function RailButton({ item, active }: { item: RailItem; active: boolean }) {
  const setRail = useWorkspace((state) => state.setRail);
  const badge = item.useBadge?.() ?? false;
  return (
    <button
      type="button"
      aria-label={item.label}
      title={item.label}
      aria-current={active ? "page" : undefined}
      onClick={() => {
        // The active item goes to its page's home; Studio keeps the work in front.
        if (useWorkspace.getState().rail === item.featureId && item.featureId !== "studio") useWorkspace.getState().showRailHome(item.featureId);
        else setRail(item.featureId);
      }}
      className={cx(BUTTON, active && "bg-sidebar-selected")}
    >
      <GlyphIcon glyph={item.icon} size={16} />
      {badge ? (
        <span aria-hidden className="absolute top-[5px] right-[4px] size-[7px] rounded-full bg-status-needs-you outline-[1.5px] outline-surface-chrome outline-solid" />
      ) : null}
    </button>
  );
}

function MoreButton({ item }: { item: RailItem }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // A page that isn't pinned (Tasks, Files …) shows More as the place you are (Figma 3e.5).
  const rail = useWorkspace((state) => state.rail);
  const order = useRailPrefs((state) => state.order);
  const pinnedMap = useRailPrefs((state) => state.pinned);
  const onUnpinned = registry.rail.some((entry) => entry.featureId === rail && entry.position !== "bottom" && !isPinned(entry, { order, pinned: pinnedMap }));
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-label="Customize the rail"
        title={item.label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cx(BUTTON, (open || onUnpinned) && "bg-sidebar-selected")}
      >
        <GlyphIcon glyph={item.icon} size={16} />
      </button>
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} label="Customize the rail" side="right" width={272} className="ml-[7px]">
        <RailPicker onGo={() => setOpen(false)} />
      </Popover>
    </>
  );
}

/** The Customize the rail list (91.1–91.3). Drag a grip, or Alt+↑/↓ on a focused row, to reorder. */
function RailPicker({ onGo }: { onGo(): void }) {
  const order = useRailPrefs((state) => state.order);
  const pinnedMap = useRailPrefs((state) => state.pinned);
  const prefs = { order, pinned: pinnedMap };
  const top = orderedTop(registry.rail, prefs);
  const pinnedTop = top.filter((item) => isPinned(item, prefs));
  const unpinned = top.filter((item) => !isPinned(item, prefs));
  const bottom = registry.rail.filter((item) => item.position === "bottom");
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const drop = (beforeId: string | null) => {
    if (dragging) useRailPrefs.getState().move(dragging, beforeId, registry.rail);
    setDragging(null);
    setOver(null);
  };
  const nudge = (item: RailItem, delta: -1 | 1) => {
    const ids = pinnedTop.map((entry) => entry.featureId);
    const at = ids.indexOf(item.featureId);
    const target = at + delta;
    if (at < 1 || target < 1 || target >= ids.length) return;
    useRailPrefs.getState().move(item.featureId, delta === -1 ? ids[target]! : ids[target + 1] ?? null, registry.rail);
  };

  const row = (item: RailItem, pinned: boolean) => {
    const locked = LOCKED.has(item.featureId);
    const draggable = pinned && !locked;
    return (
      <div
        key={item.featureId}
        draggable={draggable}
        tabIndex={draggable ? -1 : undefined}
        onDragStart={(event) => { setDragging(item.featureId); event.dataTransfer.effectAllowed = "move"; }}
        onDragEnd={() => { setDragging(null); setOver(null); }}
        onDragOver={(event) => { if (dragging && pinned && item.featureId !== "studio" && item.position === "top") { event.preventDefault(); setOver(item.featureId); } }}
        onDrop={(event) => { event.preventDefault(); drop(item.featureId); }}
        onKeyDown={(event) => {
          if (!draggable || !event.altKey) return;
          if (event.key === "ArrowUp") { event.preventDefault(); nudge(item, -1); }
          else if (event.key === "ArrowDown") { event.preventDefault(); nudge(item, 1); }
        }}
        className={cx(
          "flex h-8 items-center gap-2 rounded-sm pr-2 pl-1 hover:bg-surface-hover",
          dragging === item.featureId && "opacity-50",
          over === item.featureId && dragging !== item.featureId && "shadow-[inset_0_1px_0_var(--ring)]",
        )}
      >
        <span aria-hidden className={cx("flex w-3 shrink-0 justify-center text-text-faint", draggable ? "cursor-grab" : "invisible")}>
          <Icon icon={GripVertical} size={12} />
        </span>
        {/* The name opens the page, so a destination that isn't pinned is still one click away. */}
        <button
          type="button"
          onClick={() => { onGo(); useWorkspace.getState().showRailHome(item.featureId); }}
          title={`Open ${item.label}`}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left"
        >
          <GlyphIcon glyph={item.icon} size={16} className="shrink-0 text-text-muted" />
          <span className="type-body min-w-0 flex-1 truncate text-text-primary">{item.label}</span>
        </button>
        {locked ? (
          <span title="Always pinned" className="flex size-4 items-center justify-center text-text-faint"><Icon icon={Lock} size={14} /></span>
        ) : (
          <Switch checked={pinned} onChange={(next) => useRailPrefs.getState().setPinned(item.featureId, next)} label={pinned ? `Unpin ${item.label}` : `Pin ${item.label}`} />
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col">
      <div className="type-body-medium flex h-[30px] items-center px-2 text-text-primary">Customize the rail</div>
      <div className="type-caption mt-0.5 flex h-6 items-center px-2 text-text-faint">Pinned</div>
      {pinnedTop.map((item) => row(item, true))}
      {bottom.map((item) => row(item, true))}
      {unpinned.length ? (
        <>
          <div className="-mx-1 my-0.5 h-px bg-border-default" />
          <div className="type-caption flex h-6 items-center px-2 text-text-faint">Not pinned</div>
          {unpinned.map((item) => row(item, false))}
        </>
      ) : null}
      <div className="-mx-1 my-0.5 h-px bg-border-default" />
      <div className="flex h-7 items-center gap-2 px-2">
        <span className="type-caption min-w-0 flex-1 text-text-faint">Drag to reorder</span>
        <button type="button" onClick={() => useRailPrefs.getState().reset()} className="type-small-medium rounded-sm px-1 text-text-primary hover:bg-surface-hover">Reset</button>
      </div>
    </div>
  );
}
