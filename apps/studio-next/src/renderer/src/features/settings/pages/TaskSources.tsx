import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import { BrandLogo, Button, cx, GlyphIcon, Pill, type BrandName } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { useLocalP1 } from "../data/local-p1";
import { fetchConnectedServices, fetchGithubStatus } from "../data/prefs-api";
import { fetchTaskSources, sourceKinds, taskSourceRows, type TaskSourceRow } from "../data/task-sources";
import { useRemote } from "../data/use-remote";
import { useSettings } from "../store";

/**
 * 14.3 Settings · Task sources (`3080:30313`). Real data: the trackers Tasks reads (`tasks.sources.list`
 * on Main, with their labels), GitHub readiness (`/api/github/status`) and the other trackers from
 * Connect apps (`/api/integrations`). Hide is kept on
 * this device until a task-sources route stores it (gap).
 */
export function TaskSourcesPage() {
  const fixture = fixtureActive("figma");
  const github = useRemote("task-sources:github", () => fetchGithubStatus(), !fixture);
  const services = useRemote("task-sources:services", fetchConnectedServices, !fixture);
  const owned = useRemote("task-sources:sources", fetchTaskSources, !fixture);
  const hidden = useLocalP1((state) => state.hiddenTaskSources);
  const setLocal = useLocalP1((state) => state.set);
  const [expanded, setExpanded] = useState<string | null>(fixture ? "gitlab" : null);

  const rows = taskSourceRows({
    githubReady: fixture ? true : github.data?.authenticated ?? false,
    connected: fixture ? new Set() : services.data ?? new Set(),
    connectAppsUnavailable: !fixture && services.status !== "ready" && services.status !== "loading",
    hidden,
    ...(fixture ? {} : { sources: sourceKinds(owned.data) }),
  });
  const visibleCount = rows.filter((row) => !row.hidden).length;
  const toggleHidden = (row: TaskSourceRow) => setLocal("hiddenTaskSources", { ...hidden, [row.id]: !row.hidden });

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="type-title m-0 text-text-primary">Task sources</h1>
        <p className="type-body m-0 text-text-muted">Connect issue trackers for boards and Tasks.</p>
      </header>
      <div role="group" aria-label="Task sources" className="overflow-hidden rounded-[12px] border border-border-default bg-surface-base">
        {rows.map((row) => (
          <SourceRow
            key={row.id}
            row={row}
            open={expanded === row.id}
            canHide={row.hidden || visibleCount > 1}
            onToggle={() => setExpanded((current) => (current === row.id ? null : row.id))}
            onHide={() => toggleHidden(row)}
          />
        ))}
        <p className="type-small m-0 px-4 py-3.5 text-text-muted">Credentials live in Connect apps. Keep ≥1 active.</p>
      </div>
    </div>
  );
}

function SourceRow({ row, open, canHide, onToggle, onHide }: { row: TaskSourceRow; open: boolean; canHide: boolean; onToggle(): void; onHide(): void }) {
  const openSettings = useSettings((state) => state.open);
  const connect = () => openSettings(row.id === "github" ? "git" : "connect-apps");
  return (
    <div className="border-b border-border-default">
      <div className="flex items-center gap-3 px-4 py-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-[10px] border border-border-default bg-surface-base">
          <BrandLogo brand={row.id as BrandName} size={20} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-2">
            <span className="type-body-medium text-text-primary">{row.name}</span>
            {!row.ready ? <Pill tone="info">Connect required</Pill> : row.hidden ? <Pill tone="neutral">Hidden</Pill> : <Pill tone="done">Ready</Pill>}
            {row.stepsDone < row.steps.length ? <span className="type-caption rounded-sm bg-action-secondary px-1.5 text-text-muted">{`${row.stepsDone}/${row.steps.length}`}</span> : null}
          </span>
          <span className="type-small truncate text-text-muted">{row.description}</span>
        </span>
        <Button size="sm" variant="outline" disabled={!canHide} onClick={onHide}>{row.hidden ? "Show" : "Hide"}</Button>
        <button type="button" aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} ${row.name} steps`} onClick={onToggle} className="flex size-6 items-center justify-center rounded-sm text-text-muted hover:bg-surface-hover">
          <GlyphIcon glyph={open ? ChevronDown : ChevronRight} size={14} />
        </button>
      </div>
      {open ? (
        <ol className="m-0 flex list-none flex-col pr-4 pb-3 pl-[68px]">
          {row.steps.map((step, index) => (
            <li key={step.id} className={cx("flex items-center gap-3 py-2.5", index > 0 && "border-t border-border-default")}>
              <span className={cx("flex size-6 shrink-0 items-center justify-center rounded-full", step.done ? "bg-tint-done text-tint-text-done" : "border border-border-strong text-text-primary")}>
                {step.done ? <GlyphIcon glyph={Check} size={12} /> : <span className="type-caption">{index + 1}</span>}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="type-body-medium text-text-primary">{step.title}</span>
                <span className="type-small text-text-muted">{step.description}</span>
              </span>
              {step.id === "connect" && !step.done ? (
                <Button size="sm" variant="primary" onClick={connect}>{row.id === "github" ? "Open Git settings" : "Open Connect apps"}</Button>
              ) : step.id === "show" ? (
                <Button size="sm" variant="outline" disabled={!canHide} onClick={onHide}>{row.hidden ? "Show" : "Hide"}</Button>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
