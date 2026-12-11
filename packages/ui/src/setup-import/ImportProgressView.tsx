import { useState } from "react";
import type { ImportRun, ImportRunItem } from "@matrix-os/contracts/setup-import";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { DetailsToggle } from "../compute-onboarding/PageHero.js";
import { itemDetail, itemPill, runHeadline, runOutcome, runPercent } from "./setup-import-model.js";
import type { PillTone } from "../studio/primitives/primitive-model.js";

type RowId = "live" | "projects" | "skills" | "mcp" | "history";
const ROWS: ReadonlyArray<{ id: RowId; title: string; kinds: ReadonlySet<ImportRunItem["kind"]> }> = [
  { id: "live", title: "Live panes", kinds: new Set(["live_pane"]) },
  { id: "projects", title: "Projects & worktrees", kinds: new Set(["project", "worktree"]) },
  { id: "skills", title: "Skills & agents", kinds: new Set(["skill", "agent", "rabbit"]) },
  { id: "mcp", title: "MCPs & config", kinds: new Set(["mcp", "config"]) },
  { id: "history", title: "History archive", kinds: new Set(["transcript_batch"]) },
];

const sum = (items: readonly ImportRunItem[]) => items.reduce((total, item) => total + item.count, 0);

function rowDetail(id: RowId, items: readonly ImportRunItem[]): string {
  const imported = items.filter((item) => item.status === "imported");
  if (id === "live") return `${sum(imported)} attached · 0 restarted`;
  if (id === "skills") {
    const renamed = imported.filter((item) => item.conflict).length;
    return `${sum(imported.filter((item) => !item.conflict))} imported${renamed > 0 ? ` · ${renamed} renamed` : ""}`;
  }
  if (id === "mcp") {
    const keys = imported.reduce((total, item) => total + item.needsVault, 0);
    return `${sum(imported)} imported${keys > 0 ? ` · ${keys} keys need Vault` : ""}`;
  }
  return items.length === 1 ? itemDetail(items[0]!) : items.map((item) => item.summary).join(" · ");
}

/** The row's pill is its least-finished item's. */
function rowPill(items: readonly ImportRunItem[]): { tone: PillTone; label: string } {
  const live = items.filter((item) => item.status !== "skipped");
  const pick = live.find((item) => item.status === "running") ?? live.find((item) => item.status === "failed")
    ?? live.find((item) => item.status === "imported" && item.needsVault > 0) ?? live.find((item) => item.status === "imported") ?? live[0] ?? items[0]!;
  return itemPill(pick);
}

type ControlAction = "pause" | "resume" | "cancel" | "skip_insights";

function ImportRow({ row, run, busy, onUndo, onControl }: {
  row: (typeof ROWS)[number];
  run: ImportRun;
  busy: boolean;
  onUndo: (itemIds: string[]) => void;
  onControl: (action: ControlAction) => void;
}) {
  const items = run.items.filter((item) => row.kinds.has(item.kind) && !item.rejected);
  if (items.length === 0) return null;
  const pill = rowPill(items);
  const undoable = items.filter((item) => item.status === "imported").map((item) => item.id);
  const paused = run.status === "paused";
  const streams = row.id === "history" && (paused || items.some((item) => item.status === "running"));
  return (
    <li className="cx-row-card" data-testid={`import-row-${row.id}`}>
      <div><span className="cx-card-title">{row.title}{row.id === "live" ? ` (${sum(items)})` : ""}</span><span className="cx-meta">{rowDetail(row.id, items)}</span></div>
      <Pill tone={pill.tone}>{pill.label}</Pill>
      {streams
        ? <Button tone="studio" variant="secondary" size="sm" disabled={busy} onClick={() => onControl(paused ? "resume" : "pause")}>{paused ? "Resume" : "Pause"}</Button>
        : <Button tone="studio" variant="secondary" size="sm" disabled={busy || undoable.length === 0} onClick={() => onUndo(undoable)}>{row.id === "live" ? "Detach" : "Undo"}</Button>}
    </li>
  );
}

const INSIGHTS_PILL: Record<ImportRun["insights"], { tone: PillTone; label: string }> = {
  done: { tone: "done", label: "Done" }, running: { tone: "info", label: "Running…" }, skipped: { tone: "neutral", label: "Skipped" },
  failed: { tone: "failed", label: "Failed" }, queued: { tone: "neutral", label: "Up next" },
};

function InsightsRow({ insights, busy, onReport, onSkip }: { insights: ImportRun["insights"]; busy: boolean; onReport: () => void; onSkip: () => void }) {
  const pill = INSIGHTS_PILL[insights];
  return (
    <li className="cx-row-card" data-testid="import-row-insights">
      <div><span className="cx-card-title">AI Insights & Academy</span><span className="cx-meta">{insights === "done" ? "Welcome report ready" : "Queued · runs locally on Main"}</span></div>
      <Pill tone={pill.tone}>{pill.label}</Pill>
      {insights === "done" ? <Button tone="studio" size="sm" onClick={onReport}>Open</Button>
        : <Button tone="studio" variant="secondary" size="sm" disabled={busy || insights !== "queued"} onClick={onSkip}>Skip</Button>}
    </li>
  );
}

/** Figma 87.7: overall progress with checkpoints, one row per kind, per-row Undo / Detach. */
/** After a cancel, or a failure that imported nothing, the page still has a way on (UI re-review N1). */
function NextStep({ run, busy, onStartAgain, onRetry }: { run: ImportRun; busy: boolean; onStartAgain: () => void; onRetry: () => void }) {
  if (run.status === "partial") {
    return <Button tone="studio" variant="secondary" size="sm" disabled={busy} onClick={onRetry}>Retry</Button>;
  }
  const stopped = run.status === "cancelled" || (run.status === "failed" && run.counts.imported === 0);
  if (!stopped) return null;
  return (
    <>
      {run.status === "failed" ? <Button tone="studio" size="sm" disabled={busy} onClick={onRetry}>Retry</Button> : null}
      <Button tone="studio" variant={run.status === "failed" ? "secondary" : "primary"} size="sm" disabled={busy} onClick={onStartAgain}>Start again</Button>
    </>
  );
}

export function ImportProgressView({ run, busy, onUndo, onControl, onBackground, onReport, onStartAgain, onRetry }: {
  run: ImportRun;
  busy: boolean;
  onUndo: (itemIds: string[]) => void;
  onControl: (action: "pause" | "resume" | "cancel" | "skip_insights") => void;
  onBackground?: () => void;
  onReport: () => void;
  /** Back to detect, to pick tools again. */
  onStartAgain: () => void;
  /** Plan the same import again (a new preview of the same sources). */
  onRetry: () => void;
}) {
  const [details, setDetails] = useState(false);
  const active = run.status === "running" || run.status === "paused";
  return (
    <>
      <section className="cx-card" aria-label="Import progress" data-testid="import-progress">
        <div className="cx-card-head">
          <span className="cx-card-title" role="status">{active ? runHeadline(run) : runOutcome(run)}</span>
          {run.checkpointAt ? <Pill tone="info">Checkpoint saved</Pill> : null}
          {run.counts.skipped > 0 ? <Pill>{run.counts.skipped} skipped</Pill> : null}
        </div>
        <div className="cx-progress" role="progressbar" aria-label="Import progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={runPercent(run)}><span style={{ width: `${runPercent(run)}%` }} /></div>
        {run.pausedReason ? <p className="cx-meta" role="status">{run.pausedReason}</p> : null}
      </section>
      <ol className="cx-checklist setup-import-progress-list">
        {ROWS.map((row) => <ImportRow key={row.id} row={row} run={run} busy={busy} onUndo={onUndo} onControl={onControl} />)}
        <InsightsRow insights={run.insights} busy={busy} onReport={onReport} onSkip={() => onControl("skip_insights")} />
      </ol>
      {details ? (
        <ul className="cx-checklist" aria-label="Import details">
          {run.items.map((item) => <li key={item.id}>{item.label}: {item.rejected ?? itemPill(item).label}{item.error ? ` · ${item.error}` : ""}</li>)}
        </ul>
      ) : null}
      <div className="cx-actions">
        <span className="cx-meta">{run.corruptLines > 0 ? `${run.corruptLines} corrupt lines skipped.` : "Re-runs skip what is already here."}</span>
        <span className="cx-spacer" />
        {active ? <Button tone="studio" variant="secondary" size="sm" disabled={busy} onClick={() => onControl("cancel")}>Cancel</Button> : null}
        {active && onBackground ? <Button tone="studio" variant="secondary" size="sm" onClick={onBackground}>Background</Button> : null}
        {!active && run.counts.imported > 0 ? <Button tone="studio" size="sm" onClick={onReport}>Welcome report</Button> : null}
        <NextStep run={run} busy={busy} onStartAgain={onStartAgain} onRetry={onRetry} />
        <DetailsToggle open={details} onToggle={() => setDetails((value) => !value)} />
      </div>
    </>
  );
}
