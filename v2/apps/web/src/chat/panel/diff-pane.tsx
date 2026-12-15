import { ChatError, hostChats } from "@mos/client/chat";
import type { DiffResult } from "@mos/contracts";
import { DiffView, type DiffViewFile } from "@mos/ui/components/diff-view";
import { IconButton } from "@mos/ui/components/icon-button";
import { StateMessage } from "@mos/ui/components/state-message";
import { Button } from "@mos/ui/components/button";
import { FileDiff, GitBranch, LoaderCircle, RotateCw, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";

import type { ChatFolder } from "../folder";

import { GitCommands } from "./git-commands";

type Loaded =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly diff: DiffResult }
  | { readonly state: "failed"; readonly message: string };

const sections = (patch: string) => {
  const byPath = new Map<string, string[]>();
  for (const chunk of patch.split(/^(?=diff --git )/m)) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/m.exec(chunk);
    if (!header?.[2]) continue;
    const lines = chunk.split("\n");
    const start = lines.findIndex((line) => line.startsWith("@@"));
    byPath.set(
      header[2],
      start === -1 ? [] : lines.slice(start).filter((line, index, all) => index < all.length - 1 || line),
    );
  }
  return byPath;
};

export const toViewFiles = (diff: Extract<DiffResult, { kind: "repo" }>): DiffViewFile[] => {
  const lines = sections(diff.patch);
  return diff.files.map((file) => ({ ...file, lines: lines.get(file.path) ?? [] }));
};

const read = (computerId: ChatFolder["computerId"], cwd: string, done: (loaded: Loaded) => void) =>
  hostChats(computerId)
    .readDiff(cwd)
    .then(
      (diff) => done({ state: "ready", diff }),
      (error: unknown) => {
        if (!(error instanceof ChatError)) throw error;
        done({ state: "failed", message: error.message });
      },
    );

export const DiffPane = ({ folder }: { folder: ChatFolder }) => {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const { computerId } = folder;
  const cwd = folder.path ?? "~";
  useEffect(() => {
    if (loaded.state !== "loading") return;
    let live = true;
    read(computerId, cwd, (next) => {
      if (live) setLoaded(next);
    });
    return () => {
      live = false;
    };
  }, [computerId, cwd, loaded.state]);
  const refresh = () => {
    setLoaded({ state: "loading" });
  };

  if (loaded.state === "loading")
    return (
      <div className="grid size-full place-items-center text-muted-foreground">
        <LoaderCircle aria-label="Reading the diff" className="size-4 animate-spin" />
      </div>
    );
  if (loaded.state === "failed" || loaded.diff.kind === "not-repo")
    return (
      <div className="grid size-full place-items-center">
        <StateMessage
          icon={loaded.state === "failed" ? <TriangleAlert /> : <FileDiff />}
          tone={loaded.state === "failed" ? "failed" : "neutral"}
          title={loaded.state === "failed" ? "Could not read the diff" : "Not a Git repository"}
          body={loaded.state === "failed" ? loaded.message : `${folder.title}, which is not tracked by Git.`}
          action={<Button onClick={refresh}>Try again</Button>}
        />
      </div>
    );
  const diff = loaded.diff;
  const added = diff.files.reduce((sum, file) => sum + file.additions, 0);
  const removed = diff.files.reduce((sum, file) => sum + file.deletions, 0);
  return (
    <div className="flex size-full min-h-0 flex-col">
      <div className="flex h-row shrink-0 items-center gap-2 border-b border-border px-3 text-small text-muted-foreground">
        <GitBranch className="size-3.5 shrink-0" />
        <span className="truncate">{diff.branch ?? "No branch"}</span>
        <span className="tabular-nums">
          {diff.files.length === 1 ? "1 file" : `${diff.files.length} files`} ·{" "}
          <span className="text-diff-add-fg">+{added}</span> <span className="text-diff-del-fg">−{removed}</span>
        </span>
        <span className="flex-1" />
        <IconButton size="sm" label="Refresh diff" icon={<RotateCw />} onClick={refresh} />
      </div>
      <GitCommands folder={folder} refresh={refresh} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {diff.files.length === 0 ? (
          <StateMessage icon={<FileDiff />} title="No changes" body="The working tree matches the last commit." />
        ) : (
          <DiffView files={toViewFiles(diff)} truncated={diff.truncated} />
        )}
      </div>
    </div>
  );
};
