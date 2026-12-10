import { useId, type ReactNode } from "react";
import { FileText, RotateCw } from "lucide-react";
import { Button } from "../Button.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { DANGER_TEXT_COLOR } from "../status-text.js";
import { SOURCE_CONTROL_COPY, SOURCE_CONTROL_STATUS_COLOR, SOURCE_CONTROL_STATUS_LABEL } from "./source-control-model.js";
import type { SourceControlFile, SourceControlFileStatus } from "./source-control-port.js";

export function SourceControlStatusLetter({ status }: { status: SourceControlFileStatus }) {
  return (
    <span className="st-sc-status" data-status={status} title={SOURCE_CONTROL_STATUS_LABEL[status]} style={{ color: SOURCE_CONTROL_STATUS_COLOR[status] }}>
      {status}
    </span>
  );
}

/** "+3 −2"; 3h.1's Changes list leaves out "−0" for new files. */
export function SourceControlLineCounts({ additions, deletions, hideZeroDeletions }: { additions: number; deletions: number; hideZeroDeletions?: boolean }) {
  return (
    <span className="st-sc-counts">
      <span className="st-sc-add">+{additions}</span>
      {hideZeroDeletions && deletions === 0 ? null : <span className="st-sc-del">−{deletions}</span>}
    </span>
  );
}

export function SourceControlAlert({ children }: { children: ReactNode }) {
  return <p className="st-sc-alert" role="alert" style={{ color: DANGER_TEXT_COLOR }}>{children}</p>;
}

/**
 * A failed status read. With nothing loaded yet it is the empty-state card with Try again; over a stale list it is
 * a one-line alert with Try again, so the old list stays readable.
 */
export function SourceControlLoadError({ stale, onRetry, notRepository = false }: { stale: boolean; onRetry: () => void; notRepository?: boolean }) {
  const title = notRepository ? SOURCE_CONTROL_COPY.notRepositoryTitle : SOURCE_CONTROL_COPY.loadErrorTitle;
  const description = notRepository ? SOURCE_CONTROL_COPY.notRepositoryDescription : SOURCE_CONTROL_COPY.loadErrorDescription;
  const retry = (
    <Button tone="studio" variant="outline" size="sm" onClick={onRetry}>
      <RotateCw aria-hidden strokeWidth={1.75} />Try again
    </Button>
  );
  if (stale) {
    return <div className="st-sc-alert-row"><SourceControlAlert>{title}.</SourceControlAlert>{retry}</div>;
  }
  return <EmptyState icon={RotateCw} title={title} description={description} actions={retry} />;
}

export interface SourceControlFileButtonProps {
  file: SourceControlFile;
  /** The visible label: the file name in 3h.1, the full path in 83.7. */
  label: string;
  current: boolean;
  onSelect(): void;
  icon?: boolean;
  hideZeroDeletions?: boolean;
  /** Where the status letter sits: after the counts (3h.1) or before the path (83.7, rendered by the row). */
  statusAfter?: boolean;
}

/** One selectable changed-file row button; counts and status describe it without becoming part of its name. */
export function SourceControlFileButton({ file, label, current, onSelect, icon, hideZeroDeletions, statusAfter }: SourceControlFileButtonProps) {
  const metaId = useId();
  return (
    <button type="button" className="st-sc-file" aria-label={label} aria-describedby={metaId} aria-current={current ? "true" : undefined} title={file.path} onClick={onSelect}>
      {icon ? <FileText className="st-sc-file-icon" aria-hidden strokeWidth={1.75} /> : null}
      <span className="st-sc-file-label">{label}</span>
      <span id={metaId} className="st-sc-meta">
        <SourceControlLineCounts additions={file.additions} deletions={file.deletions} hideZeroDeletions={hideZeroDeletions} />
        {statusAfter ? <SourceControlStatusLetter status={file.status} /> : null}
      </span>
    </button>
  );
}
