"use client";

import { useState } from "react";
import { AppWindow, LayoutGrid, Monitor, Square } from "lucide-react";
import type { ViewId, ViewList, ViewSummary } from "@matrix-os/contracts/view-registry";
import { viewDetailLine } from "./model.js";

/** Frame 21.2, "Installed views". The host owns data and calls; this renders and reconciles optimistic toggles. */
export interface InstalledViewsProps {
  views: ViewList | null;
  loading?: boolean;
  error?: boolean;
  /** Resolves when the server confirmed; rejects with a fixed message to show. */
  onToggle(view: ViewId, enabled: boolean): Promise<void>;
  onRetry?(): void;
  /**
   * Uninstalls a sandboxed view; resolves with an Undo (10 minutes) once the server confirmed,
   * or rejects with a fixed message. Without it there is no Uninstall action.
   */
  onUninstall?(view: ViewId): Promise<{ undo(): Promise<void> }>;
}

/** "Uninstalled X. Undo": shown after an uninstall until it is undone or replaced. */
function UndoBanner({ title, onUndo, onDone }: { title: string; onUndo(): Promise<void>; onDone(): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const undo = () => {
    setBusy(true);
    onUndo().then(onDone, (reason: unknown) => {
      setBusy(false);
      setError(reason instanceof Error ? reason.message : "Something went wrong");
    });
  };
  return (
    <div role="status" className="flex items-center gap-3 px-4 py-2 text-[12px]" style={{ borderBottom: `1px solid ${LINE}`, color: PRIMARY }}>
      <span className="flex-1">{error ?? `Uninstalled ${title}.`}</span>
      <button type="button" className="underline" disabled={busy} onClick={undo}>{busy ? "Restoring…" : "Undo"}</button>
    </div>
  );
}

const PRIMARY = "var(--text-primary, var(--foreground, #171717))";
const SECONDARY = "var(--text-secondary, var(--muted-foreground, #737373))";
const LINE = "var(--border-default, #e5e5e5)";
const ICONS: Record<string, typeof Square> = { studio: LayoutGrid, canvas: Square, desktop: Monitor };
const BADGE: Record<ViewSummary["tier"], { label: string; bg: string; fg: string }> = {
  builtin: { label: "Built-in", bg: "rgba(127,127,127,0.14)", fg: SECONDARY },
  first_party: { label: "First-party", bg: "rgba(59,130,246,0.12)", fg: "#2563eb" },
  sandboxed: { label: "Sandboxed", bg: "rgba(127,127,127,0.14)", fg: SECONDARY },
};

function ViewSwitch({ checked, label, disabled, onChange }: { checked: boolean; label: string; disabled?: boolean; onChange(next: boolean): void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="relative h-[18px] w-8 shrink-0 rounded-full transition-colors motion-reduce:transition-none disabled:opacity-50"
      style={{ background: checked ? PRIMARY : "rgba(127,127,127,0.35)" }}
    >
      <span
        className="absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white transition-transform motion-reduce:transition-none"
        style={{ transform: `translateX(${checked ? 16 : 2}px)` }}
      />
    </button>
  );
}

export function InstalledViews({ views, loading, error, onToggle, onRetry, onUninstall }: InstalledViewsProps) {
  /** Optimistic values by view id, cleared when the server answers. */
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [undoable, setUndoable] = useState<{ title: string; undo(): Promise<void> } | null>(null);

  if (!views) {
    if (error) {
      return (
        <div className="rounded-lg border p-4 text-[13px]" style={{ borderColor: LINE, color: SECONDARY }}>
          Couldn&apos;t load your views. {onRetry ? <button type="button" className="underline" onClick={onRetry}>Retry</button> : null}
        </div>
      );
    }
    return loading ? <div aria-label="Loading views" className="h-40 animate-pulse rounded-lg motion-reduce:animate-none" style={{ background: "rgba(127,127,127,0.08)" }} /> : null;
  }

  const toggle = (view: ViewSummary, next: boolean) => {
    setPending((current) => ({ ...current, [view.id]: next }));
    setFailed(({ [view.id]: _gone, ...rest }) => rest);
    onToggle(view.id, next).then(
      () => setPending(({ [view.id]: _done, ...rest }) => rest),
      (reason: unknown) => {
        // Keep the user's choice visible next to the error rather than snapping back silently.
        setFailed((current) => ({ ...current, [view.id]: reason instanceof Error ? reason.message : "Something went wrong" }));
      },
    );
  };

  const uninstall = (view: ViewSummary) => {
    if (!onUninstall) return;
    setFailed(({ [view.id]: _gone, ...rest }) => rest);
    onUninstall(view.id).then(
      (result) => setUndoable({ title: view.title, undo: result.undo }),
      (reason: unknown) => setFailed((current) => ({ ...current, [view.id]: reason instanceof Error ? reason.message : "Something went wrong" })),
    );
  };

  return (
    <div className="overflow-hidden rounded-lg border" style={{ borderColor: LINE }}>
      {undoable ? <UndoBanner title={undoable.title} onUndo={undoable.undo} onDone={() => setUndoable(null)} /> : null}
      {views.items.map((view, index) => {
        const Icon = ICONS[view.id] ?? (view.skin ? Monitor : AppWindow);
        const badge = BADGE[view.tier];
        const enabled = pending[view.id] ?? view.enabled;
        return (
          <div key={view.id} className="flex items-center gap-3 px-4 py-3" style={{ borderTop: index === 0 ? undefined : `1px solid ${LINE}` }}>
            <Icon size={16} aria-hidden="true" style={{ color: SECONDARY }} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-medium" style={{ color: PRIMARY }}>{view.title}</span>
                <span className="rounded px-1.5 py-0.5 text-[11px] font-medium" style={{ background: badge.bg, color: badge.fg }}>{badge.label}</span>
              </div>
              <div className="truncate text-[12px]" style={{ color: SECONDARY }}>{viewDetailLine(view)}</div>
              {failed[view.id] ? <div role="alert" className="text-[12px]" style={{ color: "#dc2626" }}>{failed[view.id]}</div> : null}
            </div>
            {onUninstall && view.tier === "sandboxed"
              ? <button type="button" className="text-[12px] underline" style={{ color: SECONDARY }} onClick={() => uninstall(view)} aria-label={`Uninstall ${view.title}`}>Uninstall</button>
              : null}
            {view.isDefault
              ? <span className="text-[12px]" style={{ color: SECONDARY }}>Default</span>
              : <ViewSwitch checked={enabled} label={`${view.title}: ${enabled ? "enabled" : "disabled"}`} disabled={view.id in pending && !(view.id in failed)} onChange={(next) => toggle(view, next)} />}
          </div>
        );
      })}
      {!views.items.some((view) => view.tier === "sandboxed") && views.excluded.length === 0 ? (
        <div className="px-4 py-3 text-[12px]" style={{ borderTop: `1px solid ${LINE}`, color: SECONDARY }}>No installed views from other publishers yet</div>
      ) : null}
      <ExcludedViews excluded={views.excluded} />
    </div>
  );
}

const EXCLUSION_COPY: Record<ViewList["excluded"][number]["reason"], string> = {
  invalid_contribution: "its view description isn't valid",
  duplicate_id: "another view already uses its id",
  too_many: "it adds more views than an app may",
};

/** Codex P2: an app whose view was refused shows why, instead of the list just looking empty. */
function ExcludedViews({ excluded }: { excluded: ViewList["excluded"] }) {
  if (excluded.length === 0) return null;
  // One line per app and reason, with a count when an app has several refused views.
  const grouped = new Map<string, { app: string; reason: ViewList["excluded"][number]["reason"]; count: number }>();
  for (const entry of excluded) {
    const key = `${entry.app}:${entry.reason}`;
    const seen = grouped.get(key);
    if (seen) seen.count += 1;
    else grouped.set(key, { ...entry, count: 1 });
  }
  return (
    <ul aria-label="Views not shown" className="px-4 py-3 text-[12px]" style={{ borderTop: `1px solid ${LINE}`, color: SECONDARY }}>
      {[...grouped].slice(0, 20).map(([key, entry]) => (
        <li key={key}>{entry.app}: {entry.count > 1 ? `${entry.count} views` : "not shown"}{entry.count > 1 ? " not shown" : ""}, because {EXCLUSION_COPY[entry.reason]}.</li>
      ))}
    </ul>
  );
}
