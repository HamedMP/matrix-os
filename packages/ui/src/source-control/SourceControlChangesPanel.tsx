import { useEffect, type KeyboardEvent } from "react";
import { GitBranch, GitCommitHorizontal, GitPullRequest } from "lucide-react";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { Switch } from "../studio/primitives/Switch.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { branchLine, canOpenPullRequest, canPull, canPush, commitLabel, SOURCE_CONTROL_COPY } from "./source-control-model.js";
import type { SourceControlPort } from "./source-control-port.js";
import { SourceControlFileDiff } from "./SourceControlDiff.js";
import { SourceControlAlert, SourceControlFileButton, SourceControlLoadError, SourceControlStatusLetter } from "./SourceControlParts.js";
import { useSourceControl } from "./use-source-control.js";

export interface SourceControlChangesPanelProps {
  port: SourceControlPort;
  /** The changed-file count each time the status loads, for the strip's "Changes 3". */
  onCount?: (count: number) => void;
  /** Figma 3h.1: a file click opens its "<file> (diff)" tab instead of the inline diff. */
  onOpenDiff?: (path: string) => void;
}

/** 83.7 "Right panel · Changes" `3246:204280`: branch, switchable file list, one-line commit, inline diff. */
export function SourceControlChangesPanel({ port, onCount, onOpenDiff }: SourceControlChangesPanelProps) {
  const view = useSourceControl(port);
  const status = view.status;
  useEffect(() => { if (status) onCount?.(status.files.length); }, [onCount, status]);
  const files = status?.files ?? [];
  const excluded = new Set(view.excluded);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void view.commit();
    }
  };
  return (
    <div className="st-sc-panel" aria-busy={view.loadState === "loading" ? true : undefined}>
      {status ? (
        <div className="st-sc-panel-branch">
          <GitBranch aria-hidden strokeWidth={1.75} className="st-sc-branch-icon" />
          <span className="st-sc-panel-branch-text">{branchLine(status)}</span>
          <span className="st-sc-spacer" />
          {/* Figma 83.7 shows Pull only; Push appears while commits wait, so a commit made here can be sent. */}
          {canPush(port, status) && status.ahead > 0 ? <Button tone="studio" variant="ghost" size="sm" disabled={view.busy !== null} onClick={() => void view.push()}>Push</Button> : null}
          {canPull(port, status) ? <Button tone="studio" variant="ghost" size="sm" disabled={view.busy !== null} onClick={() => void view.pull()}>Pull</Button> : null}
        </div>
      ) : null}
      {view.loadState === "error" ? <SourceControlLoadError stale={status !== null} notRepository={view.loadErrorKind === "not_a_repository"} onRetry={() => void view.refresh()} /> : null}
      {status && files.length === 0 ? (
        <EmptyState icon={GitBranch} title={SOURCE_CONTROL_COPY.emptyTitle} description={SOURCE_CONTROL_COPY.emptyDescription} />
      ) : null}
      {files.length > 0 ? (
        <>
          <ul className="st-sc-panel-list" aria-label="Changed files">
            {files.map((file) => (
              <li key={file.path} className="st-sc-panel-row">
                <Switch checked={!excluded.has(file.path)} label={`Include ${file.path}`} onCheckedChange={(checked) => view.setIncluded(file.path, checked)} />
                <SourceControlStatusLetter status={file.status} />
                <SourceControlFileButton file={file} label={file.path} current={file.path === view.selectedPath} onSelect={() => (onOpenDiff ? onOpenDiff(file.path) : view.select(file.path))} />
              </li>
            ))}
          </ul>
          <div className="st-sc-panel-commit">
            <Input tone="studio" aria-label="Commit message" placeholder={SOURCE_CONTROL_COPY.messagePlaceholder} value={view.message}
              onChange={(event) => view.setMessage(event.target.value)} onKeyDown={onKeyDown} />
            <div className="st-sc-commit-row">
              <Button tone="studio" variant="primary" size="sm" disabled={!view.canCommit} onClick={() => void view.commit()}>
                <GitCommitHorizontal aria-hidden strokeWidth={1.75} />
                {commitLabel(view.includedPaths.length)}
              </Button>
              {status && canOpenPullRequest(port, status) ? (
                <Button tone="studio" variant="outline" size="sm" disabled={!view.canCommit} onClick={() => void view.commit({ openPullRequest: true })}>
                  <GitPullRequest aria-hidden strokeWidth={1.75} />
                  Commit and open PR
                </Button>
              ) : null}
            </div>
            {view.actionError ? <SourceControlAlert>{view.actionError}</SourceControlAlert> : null}
          </div>
          {view.selectedPath
            ? <SourceControlFileDiff path={view.selectedPath} entry={view.diffs[view.selectedPath]} density="compact" />
            : <p className="st-sc-hint">{SOURCE_CONTROL_COPY.pickFile}</p>}
        </>
      ) : null}
    </div>
  );
}
