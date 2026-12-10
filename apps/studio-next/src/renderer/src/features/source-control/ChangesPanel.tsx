import { Button, cx, EmptyState, Icon, IconButton, InfoTip, Input, Switch, Textarea } from "@matrix-os/studio-ui";
import { ArrowDownToLine, ArrowUpFromLine, ExternalLink, FileText, FolderGit2, GitBranch, GitCommitHorizontal, GitPullRequest, RefreshCw } from "lucide-react";
import { useClient } from "@/platform/client";
import { notify } from "@/platform/notifications";
import { selectActiveTab, useWorkspace } from "@/platform/workspace";
import { branchLine, commitLabel, fileName, includedPaths, pullRequestHref, STATUS_LABEL, STATUS_TONE } from "./model";
import { RepoPicker } from "./RepoPicker";
import { useActiveRepo } from "./repos";
import { commitRepo, createDraftPr, failureCopy, loadRepo, portFor, pullRepo, pushRepo, repoKey, useSourceControl, type ActionResult, type RepoEntry } from "./store";
import type { RepoRef } from "./types";
import { useRepoEntry } from "./use-repo";
import { openSourceControl } from "./open";

/**
 * Right panel · Changes. Next to a terminal or chat it is Figma 83.7 `3246:204282` (branch row with Pull,
 * a switch per file, one-line message, Commit N files). Beside a Source control tab it is the 3h.1 column
 * `3052:14429` (branch ↑↓ with refresh, message box, Commit + Push, the Changes list, Pull request).
 */
export function ChangesPanel() {
  const { repo, repos, loading } = useActiveRepo();
  const entry = useRepoEntry(repo);
  const besideDiff = useWorkspace((state) => selectActiveTab(state)?.kind === "source-control");

  if (!repo) {
    if (loading) return <div className="p-3" aria-busy />;
    return (
      <div className="p-2">
        <EmptyState icon={FolderGit2} title="No projects yet" description="Add a project to see its changes here." className="w-full" />
      </div>
    );
  }
  if (!entry || entry.phase === "loading") return <div className="p-3" aria-busy />;
  return besideDiff ? <DiffColumn repo={repo} repos={repos} entry={entry} /> : <PanelBody repo={repo} repos={repos} entry={entry} />;
}

function report(result: ActionResult, done: string) {
  if (result.ok) notify({ tone: "success", title: done, ...(result.detail ? { body: result.detail } : {}) });
  else notify({ tone: "error", title: failureCopy(result.kind, result.code) });
}

function StateCard({ repo, repos, entry }: { repo: RepoRef; repos: readonly RepoRef[]; entry: RepoEntry }) {
  const client = useClient();
  if (entry.phase === "not-git") {
    return (
      <div className="flex flex-col">
        <div className="flex h-11 items-center gap-2 border-b border-border-default px-3">
          <RepoPicker repo={repo} repos={repos}><Icon icon={FolderGit2} size={14} className="shrink-0 text-text-muted" /><span className="type-body-medium truncate text-text-primary">{repo.name}</span></RepoPicker>
        </div>
        <div className="p-2"><EmptyState icon={GitBranch} title="Not a git repository" description="Projects with git show their changes here." className="w-full" /></div>
      </div>
    );
  }
  if (entry.phase === "needs-update" && entry.meta) {
    const meta = entry.meta;
    return (
      <div className="flex flex-col">
        <div className="flex h-11 items-center gap-2 border-b border-border-default px-3">
          <RepoPicker repo={repo} repos={repos} className="flex-1">
            <Icon icon={GitBranch} size={14} className="shrink-0 text-text-muted" />
            <span className="type-body-medium truncate text-text-primary">{meta.branch ?? "Detached HEAD"}</span>
            {meta.hasUpstream ? <span className="type-caption shrink-0 text-text-faint">↑{meta.ahead} ↓{meta.behind}</span> : null}
          </RepoPicker>
        </div>
        <div className="flex items-center gap-1.5 px-3 pt-3">
          <span className="type-body text-text-primary">{meta.clean === false ? "Uncommitted changes" : meta.clean ? "No changes" : "Changes unknown"}</span>
          <InfoTip label="Why no file list">This computer’s Matrix doesn’t list changed files yet. Update Matrix on it to review and commit here.</InfoTip>
        </div>
        <span className="type-small px-3 pt-1 text-text-muted">Update this computer to commit from Studio.</span>
      </div>
    );
  }
  return (
    <div className="p-2">
      <EmptyState
        icon={GitBranch}
        title="Couldn’t load changes"
        description={entry.error === "unreachable" ? "This computer didn’t answer." : "Check that this computer is online."}
        actions={<Button size="sm" variant="outline" onClick={() => void loadRepo(client, repo)}>Try again</Button>}
        className="w-full"
      />
    </div>
  );
}

/** 83.7: the panel next to a terminal or chat. */
function PanelBody({ repo, repos, entry }: { repo: RepoRef; repos: readonly RepoRef[]; entry: RepoEntry }) {
  const client = useClient();
  const key = repoKey(repo);
  const message = useSourceControl((state) => state.messages[key] ?? "");
  const excluded = useSourceControl((state) => state.excluded[key]);
  if (entry.phase !== "ready" || !entry.status) return <StateCard repo={repo} repos={repos} entry={entry} />;
  const status = entry.status;
  const port = portFor(client, repo);
  const included = includedPaths(status.files, excluded ?? []);
  const canCommit = Boolean(message.trim()) && included.length > 0 && !entry.busy;

  const commit = async (andOpenPr: boolean) => {
    const result = await commitRepo(client, repo);
    if (!result.ok || !andOpenPr) { report(result, "Committed"); return; }
    const pushed = await pushRepo(client, repo);
    if (!pushed.ok) { report(pushed, ""); return; }
    report(await createDraftPr(client, repo), "Draft PR opened");
  };

  return (
    <div className="flex flex-col">
      <div className="flex h-11 items-center gap-2 border-b border-border-default pr-2 pl-3">
        <RepoPicker repo={repo} repos={repos} className="flex-1">
          <Icon icon={GitBranch} size={14} className="shrink-0 text-text-muted" />
          <span className="type-body-medium truncate text-text-primary">{branchLine(status)}</span>
        </RepoPicker>
        {status.ahead > 0 && status.hasRemote !== false && port.push ? (
          <Button size="sm" variant="ghost" loading={entry.busy === "push"} disabled={Boolean(entry.busy)} onClick={async () => report(await pushRepo(client, repo), "Pushed")}>Push</Button>
        ) : null}
        {status.hasRemote !== false && port.pull ? (
          <Button size="sm" variant="ghost" loading={entry.busy === "pull"} disabled={Boolean(entry.busy)} onClick={async () => report(await pullRepo(client, repo), "Pulled")}>Pull</Button>
        ) : null}
      </div>
      {status.files.length === 0 ? (
        <div className="p-2"><EmptyState icon={GitCommitHorizontal} title="No changes" description="Edits on this branch show up here, ready to commit." className="w-full" /></div>
      ) : (
        <>
          <ul aria-label="Changed files" className="flex max-h-[50vh] flex-col overflow-auto border-b border-border-default py-1">
            {status.files.slice(0, 500).map((file) => {
              const on = !(excluded ?? []).includes(file.path);
              return (
                <li key={file.path} className="group flex h-7 items-center gap-2 pr-3 pl-3 hover:bg-surface-hover">
                  <Switch checked={on} label={`${on ? "Leave out" : "Include"} ${fileName(file.path)}`} onChange={() => useSourceControl.getState().toggleIncluded(key, file.path)} />
                  <span title={STATUS_LABEL[file.status]} className={cx("type-small-medium w-3 shrink-0 text-center", STATUS_TONE[file.status])}>{file.status}</span>
                  <button type="button" title={`${file.path} · open the diff`} onClick={() => openSourceControl(repo, file.path)} className="type-small min-w-0 flex-1 truncate text-left text-text-primary hover:underline">
                    {file.path}
                  </button>
                  <span className="type-small shrink-0 text-diff-add-fg">+{file.additions}</span>
                  <span className="type-small shrink-0 text-diff-del-fg">−{file.deletions}</span>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-col gap-2.5 px-3 pt-3">
            <Input
              aria-label="Commit message"
              placeholder="Commit message"
              value={message}
              maxLength={5000}
              onChange={(event) => useSourceControl.getState().setMessage(key, event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && canCommit) { event.preventDefault(); void commit(false); } }}
              className="w-full"
            />
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="primary" icon={GitCommitHorizontal} loading={entry.busy === "commit"} disabled={!canCommit} onClick={() => void commit(false)}>{commitLabel(included.length)}</Button>
              {port.createDraftPullRequest && !status.pullRequest ? (
                <Button size="sm" variant="outline" icon={GitPullRequest} disabled={!canCommit} onClick={() => void commit(true)}>Commit and open PR</Button>
              ) : null}
            </div>
          </div>
          <span className="type-small px-3 pt-3 text-text-faint">Click a file for diff.</span>
        </>
      )}
      <PullRequestLine repo={repo} entry={entry} compact />
    </div>
  );
}

/** 3h.1: the column beside the diff tab. */
function DiffColumn({ repo, repos, entry }: { repo: RepoRef; repos: readonly RepoRef[]; entry: RepoEntry }) {
  const client = useClient();
  const key = repoKey(repo);
  const message = useSourceControl((state) => state.messages[key] ?? "");
  const excluded = useSourceControl((state) => state.excluded[key]);
  const selected = useSourceControl((state) => state.selected[key] ?? null);
  if (entry.phase !== "ready" || !entry.status) return <StateCard repo={repo} repos={repos} entry={entry} />;
  const status = entry.status;
  const port = portFor(client, repo);
  const included = includedPaths(status.files, excluded ?? []);
  const canCommit = Boolean(message.trim()) && included.length > 0 && !entry.busy;
  const commit = async () => report(await commitRepo(client, repo), "Committed");

  return (
    <div className="flex flex-col px-3 pt-3">
      <div className="flex h-7 items-center gap-1.5">
        <RepoPicker repo={repo} repos={repos} className="flex-1">
          <Icon icon={GitBranch} size={14} className="shrink-0 text-text-primary" />
          <span className="type-body-medium truncate text-text-primary">{status.branch}</span>
          {status.base ? <span className="type-caption shrink-0 text-text-faint">↑{status.ahead} ↓{status.behind}</span> : null}
        </RepoPicker>
        <IconButton icon={RefreshCw} label="Refresh" onClick={() => void loadRepo(client, repo)} />
      </div>
      {status.files.length ? (
        <>
          <Textarea
            aria-label="Commit message"
            placeholder="Commit message"
            value={message}
            maxLength={5000}
            onChange={(event) => useSourceControl.getState().setMessage(key, event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && canCommit) { event.preventDefault(); void commit(); } }}
            style={{ resize: "none" }}
            className="mt-2 min-h-16 w-full rounded-lg px-2.5 py-2"
          />
          <div className="mt-2 flex gap-1.5">
            <Button size="md" variant="primary" className="flex-1" loading={entry.busy === "commit"} disabled={!canCommit} onClick={() => void commit()}>{commitLabel(included.length)}</Button>
            {port.push && status.ahead > 0 && status.hasRemote !== false ? <Button size="md" variant="outline" icon={ArrowUpFromLine} loading={entry.busy === "push"} disabled={Boolean(entry.busy)} onClick={async () => report(await pushRepo(client, repo), "Pushed")}>Push</Button> : null}
          </div>
        </>
      ) : (
        <div className="mt-2 flex gap-1.5">
          {port.push && status.ahead > 0 && status.hasRemote !== false ? <Button size="md" variant="outline" icon={ArrowUpFromLine} loading={entry.busy === "push"} disabled={Boolean(entry.busy)} onClick={async () => report(await pushRepo(client, repo), "Pushed")}>Push</Button> : null}
          {port.pull && status.behind > 0 && status.hasRemote !== false ? <Button size="md" variant="outline" icon={ArrowDownToLine} loading={entry.busy === "pull"} disabled={Boolean(entry.busy)} onClick={async () => report(await pullRepo(client, repo), "Pulled")}>Pull</Button> : null}
        </div>
      )}
      <div className="mt-5 flex items-center justify-between">
        <span className="type-small text-text-muted">Changes</span>
        <span className="type-small text-text-muted">{status.files.length}</span>
      </div>
      {status.files.length === 0 ? <span className="type-small pt-1.5 text-text-muted">No changes on {status.branch}.</span> : null}
      <ul aria-label="Changed files" className="mt-1 flex flex-col">
        {status.files.slice(0, 500).map((file) => (
          <li key={file.path}>
            <button
              type="button"
              title={file.path}
              aria-current={selected === file.path || undefined}
              onClick={() => { useSourceControl.getState().select(key, file.path); document.getElementById(cardId(repo, file.path))?.scrollIntoView({ block: "start", behavior: "smooth" }); }}
              className={cx("-mx-1.5 flex h-[26px] w-[calc(100%+12px)] items-center gap-2 rounded-md px-1.5 text-left", selected === file.path ? "bg-sidebar-selected" : "hover:bg-sidebar-hover")}
            >
              <Icon icon={FileText} size={14} className="shrink-0 text-text-muted" />
              <span className="type-body min-w-0 flex-1 truncate text-text-primary">{fileName(file.path)}</span>
              {file.additions ? <span className="type-small shrink-0 text-diff-add-fg">+{file.additions}</span> : null}
              {file.deletions ? <span className="type-small shrink-0 text-diff-del-fg">−{file.deletions}</span> : null}
              <span title={STATUS_LABEL[file.status]} className={cx("type-small-medium w-3 shrink-0 text-center", STATUS_TONE[file.status])}>{file.status}</span>
            </button>
          </li>
        ))}
      </ul>
      <span className="type-small mt-5 text-text-muted">Pull request</span>
      <PullRequestLine repo={repo} entry={entry} />
    </div>
  );
}

export const cardId = (repo: RepoRef, path: string): string => `sc-${repo.computer}-${repo.slug}-${path}`.replace(/[^A-Za-z0-9_-]/g, "_");

function PullRequestLine({ repo, entry, compact = false }: { repo: RepoRef; entry: RepoEntry; compact?: boolean }) {
  const client = useClient();
  const status = entry.status;
  if (!status) return null;
  const pr = status.pullRequest;
  const port = portFor(client, repo);
  if (pr) {
    const href = pullRequestHref(pr.url);
    return (
      <div className={cx("flex items-center gap-2", compact ? "px-3 pt-3" : "pt-1.5")}>
        <Icon icon={GitPullRequest} size={14} className="shrink-0 text-text-muted" />
        <span className="type-body min-w-0 flex-1 truncate text-text-primary">#{pr.number} {pr.title}</span>
        {pr.draft ? <span className="type-caption shrink-0 rounded-sm bg-action-secondary px-1.5 text-text-muted">Draft</span> : null}
        {href ? <IconButton icon={ExternalLink} label="Open on GitHub" onClick={() => window.open(href, "_blank", "noopener,noreferrer")} /> : null}
      </div>
    );
  }
  if (compact) return null;
  return (
    <div className="flex flex-col items-start gap-2 pt-1.5">
      <span className="type-body text-text-muted">No PR yet for {status.branch}</span>
      {port.createDraftPullRequest ? (
        <Button size="sm" variant="outline" icon={GitPullRequest} loading={entry.busy === "pr"} disabled={Boolean(entry.busy)} onClick={async () => report(await createDraftPr(client, repo), "Draft PR opened")}>Create draft PR</Button>
      ) : null}
    </div>
  );
}
