"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AppWindow, Check, LayoutGrid, Monitor, Settings, Sparkles, Square } from "lucide-react";
import type { ViewId, ViewList, ViewSummary } from "@matrix-os/contracts/view-registry";
import { LEAVE_GRACE_MS, PREWARM_INTENT_MS, SKELETON_DELAY_MS, TIER_BADGE, nextIndex, viewPickerSections } from "./model.js";

export interface ViewPickerProps {
  /** The cached `views.list`, or null before the first answer. */
  views: ViewList | null;
  loading?: boolean;
  /** Installed views could not be loaded; built-ins stay usable. */
  error?: boolean;
  /** When the cached list was last confirmed; older than 60 s shows as stale. */
  checkedAt?: number | null;
  now?: number;
  currentView: ViewId;
  onSelect(view: ViewId): void;
  /** Hover intent on a row: warm that view's host (the host keeps at most two). */
  onPrewarm?(view: ViewId): void;
  onBuildYourOwn(): void;
  onManageViews(): void;
  onRetry?(): void;
  /** The pointer left the popover and did not come back within the grace window. */
  onDismiss?(): void;
}

const PRIMARY = "var(--text-primary, var(--foreground, #171717))";
const SECONDARY = "var(--text-secondary, var(--muted-foreground, #737373))";
const ACTIVE_BG = "var(--bg-hover, rgba(127,127,127,0.14))";
const LINE = "var(--border-default, #e5e5e5)";
const STALE_MS = 60_000;

const BUILTIN_ICONS: Record<string, typeof Square> = { studio: LayoutGrid, canvas: Square, desktop: Monitor };

function ViewIcon({ view }: { view: ViewSummary }) {
  const Icon = BUILTIN_ICONS[view.id] ?? (view.skin ? Monitor : AppWindow);
  return <Icon size={16} aria-hidden="true" style={{ color: SECONDARY }} />;
}

function TierBadge({ view }: { view: ViewSummary }) {
  const label = TIER_BADGE[view.tier];
  if (!label) return null;
  const firstParty = view.tier === "first_party";
  return (
    <span
      className="rounded px-1.5 py-0.5 text-[11px] font-medium"
      style={{ background: firstParty ? "rgba(59,130,246,0.12)" : "rgba(127,127,127,0.14)", color: firstParty ? "#2563eb" : SECONDARY }}
    >
      {label}
    </span>
  );
}

/** Frame 21.6. Rendered inside the host's popover; the host owns its position and open state. */
export function ViewPicker(props: ViewPickerProps) {
  const sections = useMemo(() => viewPickerSections(props.views), [props.views]);
  const rows = useMemo(() => sections.flatMap((section) => section.rows), [sections]);
  const actionCount = 2;
  const total = rows.length + actionCount;
  const [active, setActive] = useState(() => Math.max(0, rows.findIndex((view) => view.id === props.currentView)));
  const [showSkeleton, setShowSkeleton] = useState(false);
  const intentTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!(props.loading && props.views === null)) return;
    const timer = setTimeout(() => setShowSkeleton(true), SKELETON_DELAY_MS);
    return () => { clearTimeout(timer); setShowSkeleton(false); };
  }, [props.loading, props.views]);

  useEffect(() => () => {
    if (intentTimer.current) clearTimeout(intentTimer.current);
    if (leaveTimer.current) clearTimeout(leaveTimer.current);
  }, []);

  const hoverIntent = (view: ViewId) => {
    if (intentTimer.current) clearTimeout(intentTimer.current);
    intentTimer.current = setTimeout(() => props.onPrewarm?.(view), PREWARM_INTENT_MS);
  };
  const choose = (index: number) => {
    if (index < rows.length) props.onSelect(rows[index]!.id);
    else if (index === rows.length) props.onBuildYourOwn();
    else props.onManageViews();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (active >= 0) choose(active);
      return;
    }
    const next = nextIndex(active, total, event.key);
    if (next !== active) {
      event.preventDefault();
      setActive(next);
    }
  };
  const stale = props.checkedAt != null && props.now != null && props.now - props.checkedAt > STALE_MS;

  let index = -1;
  const rowFor = (view: ViewSummary) => {
    index += 1;
    const mine = index;
    const selected = view.id === props.currentView;
    return (
      <div
        key={view.id}
        id={`view-picker-${view.id}`}
        role="option"
        tabIndex={-1}
        aria-selected={selected}
        aria-label={`${view.title}, ${view.description}${selected ? ", current view" : ""}`}
        className="flex cursor-default items-center gap-2.5 rounded-md px-2.5 py-1.5"
        style={{ background: mine === active ? ACTIVE_BG : "transparent" }}
        onMouseEnter={() => { setActive(mine); hoverIntent(view.id); }}
        onMouseLeave={() => { if (intentTimer.current) clearTimeout(intentTimer.current); }}
        onClick={() => props.onSelect(view.id)}
      >
        <ViewIcon view={view} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium" style={{ color: PRIMARY }}>{view.title}</span>
          <span className="block truncate text-[12px]" style={{ color: SECONDARY }}>
            {view.tier === "builtin" ? view.description : view.publisher}
          </span>
        </span>
        <TierBadge view={view} />
        {selected ? <Check size={14} aria-hidden="true" style={{ color: PRIMARY }} /> : null}
      </div>
    );
  };

  const installed = sections[1]!;
  return (
    <div
      role="listbox"
      aria-label="Switch view"
      aria-activedescendant={active >= 0 && active < rows.length ? `view-picker-${rows[active]!.id}` : undefined}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onMouseEnter={() => { if (leaveTimer.current) clearTimeout(leaveTimer.current); }}
      onMouseLeave={() => {
        if (leaveTimer.current) clearTimeout(leaveTimer.current);
        leaveTimer.current = setTimeout(() => props.onDismiss?.(), LEAVE_GRACE_MS);
      }}
      className="flex w-[272px] flex-col gap-0.5 p-1.5 outline-none"
    >
      <div className="px-2.5 pb-0.5 pt-1 text-[11px] font-medium uppercase tracking-wide" style={{ color: SECONDARY }}>Built-in</div>
      {sections[0]!.rows.map(rowFor)}
      <div className="mt-1 flex items-center justify-between border-t px-2.5 pb-0.5 pt-2 text-[11px] font-medium uppercase tracking-wide" style={{ color: SECONDARY, borderColor: LINE }}>
        <span>Installed</span>
        {stale ? <span className="normal-case tracking-normal" title="Not confirmed in the last minute">stale</span> : null}
      </div>
      {showSkeleton ? (
        <div aria-label="Loading installed views" className="mx-2.5 my-1.5 h-8 animate-pulse rounded motion-reduce:animate-none" style={{ background: ACTIVE_BG }} />
      ) : props.error ? (
        <div className="flex items-center justify-between px-2.5 py-1.5 text-[12px]" style={{ color: SECONDARY }}>
          <span>Couldn&apos;t load installed views</span>
          {props.onRetry ? <button type="button" className="underline" onClick={props.onRetry}>Retry</button> : null}
        </div>
      ) : installed.rows.length === 0 && !props.loading ? (
        <div className="px-2.5 py-1.5 text-[12px]" style={{ color: SECONDARY }}>No installed views</div>
      ) : installed.rows.map(rowFor)}
      <div className="mt-1 border-t pt-1" style={{ borderColor: LINE }}>
        {[
          { key: "build", title: "Build your own view…", detail: "Describe it to the Matrix agent", Icon: Sparkles, at: rows.length, run: props.onBuildYourOwn },
          { key: "manage", title: "Manage views", detail: "Settings → Views & plugins", Icon: Settings, at: rows.length + 1, run: props.onManageViews },
        ].map(({ key, title, detail, Icon, at, run }) => (
          <div
            key={key}
            role="option"
            tabIndex={-1}
            aria-selected={false}
            aria-label={`${title} ${detail}`}
            className="flex cursor-default items-center gap-2.5 rounded-md px-2.5 py-1.5"
            style={{ background: at === active ? ACTIVE_BG : "transparent" }}
            onMouseEnter={() => setActive(at)}
            onClick={run}
          >
            <Icon size={16} aria-hidden="true" style={{ color: SECONDARY }} />
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium" style={{ color: PRIMARY }}>{title}</span>
              <span className="block text-[12px]" style={{ color: SECONDARY }}>{detail}</span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
