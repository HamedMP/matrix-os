import type { KeyboardEvent } from "react";
import { ExternalLink, GitBranch, GitPullRequest, RefreshCw, Sparkles } from "lucide-react";
import { Button } from "../Button.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { SectionHeader } from "../studio/shell/SectionHeader.js";
import { canOpenPullRequest, canPush, commitLabel, draftNotReadyCopy, fileName, pullRequestHref, SOURCE_CONTROL_COPY } from "./source-control-model.js";
import type { SourceControlPullRequest } from "./source-control-port.js";
import type { SourceControlPort } from "./source-control-port.js";
import { SourceControlAlert, SourceControlFileButton } from "./SourceControlParts.js";
import type { SourceControlView } from "./use-source-control.js";

export interface SourceControlSidebarProps {
  view: SourceControlView;
  port: SourceControlPort;
  activePath: string | null;
  onSelect(path: string): void;
}

const commitOnModEnter = (view: SourceControlView) => (event: KeyboardEvent<HTMLTextAreaElement>) => {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    void view.commit();
  }
};

/** The branch's PR: number and title, a Draft pill, and "Open on GitHub" for a safe github.com URL. */
function PullRequestRow({ pullRequest }: { pullRequest: SourceControlPullRequest }) {
  const href = pullRequestHref(pullRequest.url);
  return (
    <div className="st-sc-pr">
      <span className="st-sc-pr-title">{`#${pullRequest.number} ${pullRequest.title}`}</span>
      {pullRequest.draft ? <span className="st-sc-pr-draft">Draft</span> : null}
      <span className="st-sc-spacer" />
      {href ? (
        <a className="st-sc-pr-link" href={href} target="_blank" rel="noopener noreferrer" aria-label={`Open #${pullRequest.number} on GitHub`} title="Open on GitHub">
          <ExternalLink aria-hidden strokeWidth={1.75} />
        </a>
      ) : null}
    </div>
  );
}

/** 3h.1 source-control panel `3098:57549`: branch, message, Commit/Push, Changes and Pull request. */
export function SourceControlSidebar({ view, port, activePath, onSelect }: SourceControlSidebarProps) {
  const status = view.status;
  if (!status) return <aside className="st-sc-sidebar" aria-label="Source control" aria-busy={view.loadState === "loading" ? true : undefined} />;
  const files = status.files;
  const drafting = view.draftAgent;
  // The owner's default route names the agent when the port can ask (Matrix when it can't say); else the session's agent.
  const agent = port.getDraftAgent ? (drafting.state === "ready" && drafting.label) || "Matrix" : status.sessionAgent?.trim() || "Matrix";
  return (
    <aside className="st-sc-sidebar" aria-label="Source control">
      <div className="st-sc-branch">
        <GitBranch aria-hidden strokeWidth={1.75} className="st-sc-branch-icon" />
        <span className="st-sc-branch-name">{status.branch}</span>
        <span className="st-sc-branch-sync" aria-label={`${status.ahead} ahead, ${status.behind} behind`}>↑{status.ahead} ↓{status.behind}</span>
        <span className="st-sc-spacer" />
        <IconButton icon={RefreshCw} label="Refresh" onClick={() => void view.refresh()} />
      </div>
      {files.length > 0 ? (
        <div className="st-sc-commit">
          <textarea className="st-input st-sc-message" aria-label="Commit message" placeholder={SOURCE_CONTROL_COPY.messagePlaceholder}
            value={view.message} onChange={(event) => view.setMessage(event.target.value)} onKeyDown={commitOnModEnter(view)} rows={2} />
          <div className="st-sc-commit-row">
            <Button tone="studio" variant="primary" size="md" className="st-sc-grow" disabled={!view.canCommit} onClick={() => void view.commit()}>
              {commitLabel(view.includedPaths.length)}
            </Button>
            {canPush(port, status) ? <Button tone="studio" variant="outline" size="md" disabled={view.busy !== null} onClick={() => void view.push()}>Push</Button> : null}
          </div>
          {port.suggestCommitMessage && drafting.state !== "hidden" ? (
            <>
              <Button tone="studio" variant="ghost" size="sm" className="st-sc-suggest"
                disabled={drafting.state === "not-ready" || (view.busy === "suggest" ? false : view.busy !== null || view.includedPaths.length === 0)}
                onClick={() => void view.suggestMessage()}>
                <Sparkles aria-hidden strokeWidth={1.75} />
                {view.busy === "suggest" ? "Stop writing the message" : `Ask ${agent} to write the message`}
              </Button>
              {drafting.state === "not-ready" ? <p className="st-sc-hint st-sc-suggest-reason">{draftNotReadyCopy(drafting.reason, drafting.harness)}</p> : null}
            </>
          ) : null}
        </div>
      ) : canPush(port, status) && status.ahead > 0 ? (
        // Everything is committed but not pushed yet: Push stays, or the commits could never leave this computer.
        <div className="st-sc-commit-row">
          <Button tone="studio" variant="outline" size="md" className="st-sc-grow" disabled={view.busy !== null} onClick={() => void view.push()}>Push</Button>
        </div>
      ) : null}
      {view.actionError ? <SourceControlAlert>{view.actionError}</SourceControlAlert> : null}
      <SectionHeader label="Changes" actions={<span className="st-section-header-count">{files.length}</span>} />
      {files.length > 0 ? (
        <ul className="st-sc-list" aria-label="Changes">
          {files.map((file) => (
            <li key={file.path}>
              <SourceControlFileButton file={file} label={fileName(file.path)} current={file.path === activePath} onSelect={() => onSelect(file.path)} icon hideZeroDeletions statusAfter />
            </li>
          ))}
        </ul>
      ) : <p className="st-sc-note">{SOURCE_CONTROL_COPY.emptyTitle}</p>}
      <SectionHeader label="Pull request" />
      {status.pullRequest
        ? <PullRequestRow pullRequest={status.pullRequest} />
        : <p className="st-sc-note">{`No PR yet for ${status.branch}`}</p>}
      {!status.pullRequest && canOpenPullRequest(port, status) ? (
        <div className="st-sc-pr">
          <Button tone="studio" variant="outline" size="sm" disabled={view.busy !== null} onClick={() => void view.createDraftPullRequest()}>
            <GitPullRequest aria-hidden strokeWidth={1.75} />
            Create draft PR
          </Button>
        </div>
      ) : null}
    </aside>
  );
}
