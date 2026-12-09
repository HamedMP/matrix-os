import { useState } from "react";
import type { ImportRun, ImportRunItem } from "@matrix-os/contracts/setup-import";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { DetailsToggle } from "../compute-onboarding/PageHero.js";
import { itemDetail, itemPill, runHeadline, runOutcome, runPercent } from "./setup-import-model.js";
import type { PillTone } from "../studio/primitives/primitive-model.js";

type RowId = "live" | "projects" | "skills" | "mcp" | "history";
const ROWS: ReadonlyArray<{ id: RowId; title: string; kinds: ReadonlyArray<ImportRunItem["kind"]> }> = [
  { id: "live", title: "Live panes", kinds: ["live_pane"] },
  { id: "projects", title: "Projects & worktrees", kinds: ["project", "worktree"] },
  { id: "skills", title: "Skills & agents", kinds: ["skill", "agent", "rabbit"] },
  { id: "mcp", title: "MCPs & config", kinds: ["mcp", "config"] },
  { id: "history", title: "History archive", kinds: ["transcript_batch"] },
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

/** Figma 87.7: overall progress with checkpoints, one row per kind, per-row Undo / Detach. */
export function ImportProgressView({ run, busy, onUndo, onControl, onBackground, onReport }: {
  run: ImportRun;
  busy: boolean;
  onUndo: (itemIds: string[]) => void;
  onControl: (action: "pause" | "resume" | "cancel" | "skip_insights") => void;
  onBackground?: () => void;
  onReport: () => void;
}) {
  const [details, setDetails] = useState(false);
  const active = run.status === "running" || run.status === "paused";
  const insights = run.insights;
  const insightsPill: { tone: PillTone; label: string } = insights === "done" ? { tone: "done", label: "Done" } : insights === "running" ? { tone: "info", label: "Running…" }
    : insights === "skipped" ? { tone: "neutral", label: "Skipped" } : insights === "failed" ? { tone: "failed", label: "Failed" } : { tone: "neutral", label: "Up next" };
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
      <ol className="cx-checklist">
        {ROWS.map((row) => {
          const items = run.items.filter((item) => row.kinds.includes(item.kind) && !item.rejected);
          if (items.length === 0) return null;
          const pill = rowPill(items);
          const undoable = items.filter((item) => item.status === "imported").map((item) => item.id);
          const streaming = row.id === "history" && items.some((item) => item.status === "running");
          return (
            <li key={row.id} className="cx-row-card" data-testid={`import-row-${row.id}`}>
              <div><span className="cx-card-title">{row.title}{row.id === "live" ? ` (${sum(items)})` : ""}</span><span className="cx-meta">{rowDetail(row.id, items)}</span></div>
              <Pill tone={pill.tone}>{pill.label}</Pill>
              {streaming || (row.id === "history" && run.status === "paused") ? (
                <Button tone="studio" variant="secondary" size="sm" disabled={busy} onClick={() => onControl(run.status === "paused" ? "resume" : "pause")}>{run.status === "paused" ? "Resume" : "Pause"}</Button>
              ) : (
                <Button tone="studio" variant="secondary" size="sm" disabled={busy || undoable.length === 0} onClick={() => onUndo(undoable)}>{row.id === "live" ? "Detach" : "Undo"}</Button>
              )}
            </li>
          );
        })}
        <li className="cx-row-card" data-testid="import-row-insights">
          <div><span className="cx-card-title">AI Insights & Academy</span><span className="cx-meta">{insights === "done" ? "Welcome report ready" : "Queued · runs locally on Main"}</span></div>
          <Pill tone={insightsPill.tone}>{insightsPill.label}</Pill>
          {insights === "done" ? <Button tone="studio" size="sm" onClick={onReport}>Open</Button>
            : <Button tone="studio" variant="secondary" size="sm" disabled={busy || insights !== "queued"} onClick={() => onControl("skip_insights")}>Skip</Button>}
        </li>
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
        {!active ? <Button tone="studio" size="sm" onClick={onReport}>Welcome report</Button> : null}
        <DetailsToggle open={details} onToggle={() => setDetails((value) => !value)} />
      </div>
    </>
  );
}
