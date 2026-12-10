import { Button, EmptyState, IconButton, SegmentedControl } from "@matrix-os/studio-ui";
import { ArrowLeft, ArrowRight, FolderGit2, GitBranch, GitCommitHorizontal } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { SurfaceProps } from "@/platform/feature";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { CHANGES_PANEL } from "./open";
import { cardId } from "./ChangesPanel";
import { FileCard, type DiffMode } from "./DiffView";
import { FIXTURE_REPO } from "./fixture";
import { baseName, changeSummary, fileName } from "./model";
import { useRecipients } from "./recipients";
import { refreshRepos, useRepos } from "./repos";
import { ReviewBatchCard } from "./ReviewBatchCard";
import { useReview } from "./review";
import { loadDiff, loadRepo, repoKey, useSourceControl } from "./store";
import type { RepoRef } from "./types";
import { useRepoEntry } from "./use-repo";
import { useWorkspace } from "@/platform/workspace";

/**
 * Source control tab (3h.1 `3052:14429`): every changed file as a diff card, Unified or Split, ← → to step
 * through files, Viewed to fold one away. Comments on lines collect into a review batch (3h.4 `3095:50701`).
 */
/** Figma 3h.1 opens the first file; the rest stay folded until clicked or picked in Changes. */
const OPEN_BY_DEFAULT = 1;

export function SourceControlSurface({ tab, active }: SurfaceProps) {
  const client = useClient();
  const figma = fixtureActive("figma");
  const slug = typeof tab.params.slug === "string" ? tab.params.slug : "";
  const computer = tab.computer ?? "primary";
  const known = useRepos((state) => state.byComputer[computer]?.find((repo) => repo.slug === slug) ?? null);
  const failed = useRepos((state) => state.failed[computer] ?? false);
  const repo: RepoRef | null = figma ? FIXTURE_REPO : known;

  useEffect(() => { if (!figma) void refreshRepos(client, computer); }, [client, computer, figma]);

  if (!repo) {
    if (failed) {
      return (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState icon={FolderGit2} title="Couldn’t reach this project" description="Check that its computer is online." actions={<Button size="sm" variant="outline" onClick={() => void refreshRepos(client, computer, true)}>Try again</Button>} />
        </div>
      );
    }
    return <div className="flex-1" aria-busy />;
  }
  return <RepoDiff repo={repo} active={active} tabId={tab.id} />;
}

function RepoDiff({ repo, active, tabId }: { repo: RepoRef; active: boolean; tabId: string }) {
  const client = useClient();
  const key = repoKey(repo);
  const entry = useRepoEntry(repo);
  const [mode, setMode] = useState<DiffMode>("unified");
  const [openState, setOpenState] = useState<Record<string, boolean>>({});
  const viewed = useSourceControl((state) => state.viewed[key]);
  const selected = useSourceControl((state) => state.selected[key] ?? null);
  const diffs = useSourceControl((state) => state.diffs);
  const drafts = useReview((state) => state.drafts[key]);
  const composing = useReview((state) => state.composing[key] ?? null);
  const hasBatch = useReview((state) => Boolean(state.drafts[key]?.length || state.sent[key]));
  const recipients = useRecipients(repo, hasBatch);
  const files = useMemo(() => entry?.status?.files ?? [], [entry?.status?.files]);

  const isOpen = (path: string, index: number) => openState[path] ?? (!(viewed ?? []).includes(path) && (index < OPEN_BY_DEFAULT || path === selected));

  // The tab is named for the file in view, as Figma's "reconnect.ts (diff)".
  useEffect(() => {
    useWorkspace.getState().updateTab(tabId, { title: selected ? `${fileName(selected)} (diff)` : `${repo.name} · changes` });
  }, [repo.name, selected, tabId]);

  // Load the diffs of open cards (a few at a time; the store caches them).
  const openPaths = files.filter((file, index) => isOpen(file.path, index)).map((file) => file.path).join("\n");
  useEffect(() => {
    if (!openPaths) return;
    for (const path of openPaths.split("\n")) void loadDiff(client, repo, path);
  }, [client, repo, openPaths]);

  // Diffs go stale when the status changes (an agent edited the file): reload the open ones.
  const statusStamp = files.map((file) => `${file.path}:${file.additions}:${file.deletions}`).join("|");
  useEffect(() => {
    if (!statusStamp || !openPaths) return;
    for (const path of openPaths.split("\n")) void loadDiff(client, repo, path, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only when the status itself changes.
  }, [statusStamp]);

  // A file picked in the Changes column scrolls into view and opens.
  useEffect(() => {
    if (!selected || !active) return;
    setOpenState((was) => (was[selected] ? was : { ...was, [selected]: true }));
    document.getElementById(cardId(repo, selected))?.scrollIntoView({ block: "start" });
  }, [active, repo, selected]);

  // The Changes column belongs beside this tab: open it when the tab is shown.
  useEffect(() => {
    if (active && !useWorkspace.getState().rightPanel) useWorkspace.getState().showRightPanel(CHANGES_PANEL);
  }, [active]);

  if (!entry || entry.phase === "loading") return <div className="flex-1" aria-busy />;
  if (entry.phase !== "ready" || !entry.status) {
    const copy = entry.phase === "not-git"
      ? { title: "Not a git repository", description: "Projects with git show their changes here." }
      : entry.phase === "needs-update"
        ? { title: "Update this computer", description: "Its Matrix can’t list changed files yet." }
        : { title: "Couldn’t load changes", description: "Check that this computer is online." };
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState icon={GitBranch} title={copy.title} description={copy.description} actions={entry.phase === "error" ? <Button size="sm" variant="outline" onClick={() => void loadRepo(client, repo)}>Try again</Button> : undefined} />
      </div>
    );
  }
  const status = entry.status;
  const at = selected ? files.findIndex((file) => file.path === selected) : -1;
  const step = (delta: number) => {
    if (!files.length) return;
    const next = files[(at + delta + files.length) % files.length]!;
    useSourceControl.getState().select(key, next.path);
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-surface-base">
      <div className="flex h-10 shrink-0 items-center gap-2.5 border-b border-border-default pr-2 pl-3.5">
        <span className="type-mono-medium truncate text-text-primary">{status.branch}</span>
        {status.base ? <span className="type-small shrink-0 text-text-faint">vs {status.base}</span> : null}
        <span className="type-small shrink-0 text-text-muted">{changeSummary(files)}</span>
        <span className="flex-1" />
        <SegmentedControl label="Diff layout" value={mode} onChange={(next: string) => setMode(next === "split" ? "split" : "unified")} options={[{ value: "unified", label: "Unified" }, { value: "split", label: "Split" }]} />
        <IconButton icon={ArrowLeft} label="Previous file" disabled={files.length < 2} onClick={() => step(-1)} />
        <IconButton icon={ArrowRight} label="Next file" disabled={files.length < 2} onClick={() => step(1)} />
      </div>
      {files.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            icon={GitCommitHorizontal}
            title="No changes"
            description={status.ahead > 0 ? `${status.ahead} ${status.ahead === 1 ? "commit" : "commits"} ahead of ${baseName(status.base) ?? "the base"}, nothing uncommitted.` : "Edits on this branch show up here, ready to commit."}
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto px-3 pt-3 pb-24">
          <div className="flex flex-col gap-3">
            {files.slice(0, 300).map((file, index) => {
              const cached = diffs[`${key}|${file.path}`];
              const open = isOpen(file.path, index);
              return (
                <div key={file.path} id={cardId(repo, file.path)} className="scroll-mt-3">
                  <FileCard
                    path={file.path}
                    additions={file.additions}
                    deletions={file.deletions}
                    diff={cached?.diff ?? null}
                    state={cached?.state ?? "idle"}
                    open={open}
                    viewed={(viewed ?? []).includes(file.path)}
                    mode={mode}
                    commentsEnabled
                    comments={(drafts ?? []).filter((comment) => comment.path === file.path)}
                    composingLine={composing && composing.startsWith(`${file.path}\n`) ? Number(composing.slice(file.path.length + 1)) : null}
                    onToggleOpen={() => setOpenState((was) => ({ ...was, [file.path]: !open }))}
                    onToggleViewed={() => {
                      const wasViewed = (viewed ?? []).includes(file.path);
                      useSourceControl.getState().toggleViewed(key, file.path);
                      setOpenState((was) => ({ ...was, [file.path]: wasViewed }));
                    }}
                    onCopyPath={() => {
                      navigator.clipboard.writeText(file.path).then(
                        () => notify({ tone: "success", title: "Path copied" }),
                        (error: unknown) => { console.warn("[source-control] copy failed", error instanceof Error ? error.name : "unknown"); notify({ tone: "error", title: "Couldn’t copy" }); },
                      );
                    }}
                    onRetry={() => void loadDiff(client, repo, file.path, true)}
                    onCompose={(line) => useReview.getState().setComposing(key, line === null ? null : `${file.path}\n${line}`)}
                    onComment={(line, body) => useReview.getState().add(key, { path: file.path, line, body })}
                    onRemoveComment={(id) => useReview.getState().remove(key, id)}
                  />
                </div>
              );
            })}
            {files.length > 300 ? <span className="type-small text-text-muted">{files.length - 300} more files. Commit in parts or use a terminal.</span> : null}
          </div>
        </div>
      )}
      <div className="pointer-events-none absolute right-4 bottom-4 left-4 flex justify-end">
        <div className="pointer-events-auto"><ReviewBatchCard repo={repo} repoId={key} recipients={recipients} /></div>
      </div>
    </div>
  );
}
