import type { FilesPort } from "@mos/client";
import type { FileEntry, FileErrorCode } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { IconButton } from "@mos/ui/components/icon-button";
import { ListRow } from "@mos/ui/components/list-row";
import { ArrowUp, Folder, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";

type Listing =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly folders: readonly FileEntry[]; readonly more: boolean }
  | { readonly state: "failed"; readonly error: FileErrorCode };

const problems: Partial<Record<FileErrorCode, string>> = {
  "not-found": "This folder is not there any more.",
  "not-allowed": "Matrix only opens folders inside your home folder.",
  "not-a-folder": "That path is a file, not a folder.",
  unavailable: "Folders on this computer are not reachable right now.",
};

export const parentOf = (path: string) => {
  if (path === "~" || path === "/") return null;
  const cut = path.replace(/\/+$/, "").lastIndexOf("/");
  if (cut <= 0) return path.startsWith("~") ? "~" : "/";
  return path.slice(0, cut);
};

const usableStart = (path: string) => {
  const clean = path.trim().replace(/\/+$/, "");
  return clean === "~" || clean.startsWith("~/") || clean.startsWith("/") ? clean : "~";
};

type ListProps = {
  readonly files: FilesPort;
  readonly path: string;
  readonly selected: string;
  readonly onPick: (path: string) => void;
  readonly onOpen: (path: string) => void;
  readonly onRetry: () => void;
};

const FolderList = ({ files, path, selected, onPick, onOpen, onRetry }: ListProps) => {
  const [listing, setListing] = useState<Listing>({ state: "loading" });

  useEffect(() => {
    let live = true;
    void files.list({ path, limit: 500 }).then((result) => {
      if (!live) return;
      if (!result.ok) return setListing({ state: "failed", error: result.error });
      const folders = result.value.entries
        .filter((entry) => entry.kind === "folder" && !entry.name.startsWith("."))
        .toSorted((a, b) => a.name.localeCompare(b.name));
      setListing({ state: "ready", folders, more: result.value.nextCursor !== null || result.value.truncated });
    });
    return () => {
      live = false;
    };
  }, [files, path]);

  if (listing.state === "loading")
    return (
      <p className="flex flex-1 items-center justify-center gap-2 p-4 text-small text-muted-foreground">
        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
        Reading {path}…
      </p>
    );
  if (listing.state === "failed")
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center">
        <p className="text-small text-muted-foreground">
          {problems[listing.error] ?? "Matrix could not read this folder."}
        </p>
        <Button onClick={onRetry}>Try again</Button>
      </div>
    );
  if (listing.folders.length === 0)
    return (
      <p className="flex flex-1 items-center justify-center p-4 text-small text-muted-foreground">
        No folders in here. Pick this one, or go up.
      </p>
    );
  return (
    <>
      {listing.folders.map((folder) => (
        <ListRow
          key={folder.path}
          role="option"
          aria-selected={folder.path === selected}
          highlighted={folder.path === selected}
          icon={<Folder />}
          label={folder.name}
          onClick={() => onPick(folder.path)}
          onDoubleClick={() => onOpen(folder.path)}
        />
      ))}
      {listing.more ? <p className="px-2 py-1.5 text-caption text-muted-foreground">Showing the first 500.</p> : null}
    </>
  );
};

type FolderBrowserProps = {
  readonly files: FilesPort;
  readonly start: string;
  readonly selected: string;
  readonly onPick: (path: string) => void;
};

export const FolderBrowser = ({ files, start, selected, onPick }: FolderBrowserProps) => {
  const [path, setPath] = useState(() => usableStart(start));
  const [attempt, setAttempt] = useState(0);
  const open = (next: string) => {
    setPath(next);
    onPick(next);
  };
  const up = parentOf(path);

  return (
    <div className="flex flex-col overflow-hidden rounded-md border border-border bg-background">
      <div className="flex h-8 items-center gap-1.5 border-b border-border px-1.5">
        <IconButton size="sm" label="Up one folder" icon={<ArrowUp />} onClick={() => up && open(up)} />
        <span className="min-w-0 flex-1 truncate font-mono text-mono text-muted-foreground" title={path}>
          {path}
        </span>
      </div>
      <div role="listbox" aria-label={`Folders in ${path}`} className="flex h-56 flex-col overflow-y-auto p-1">
        <FolderList
          key={`${path}:${attempt}`}
          files={files}
          path={path}
          selected={selected}
          onPick={onPick}
          onOpen={open}
          onRetry={() => setAttempt((count) => count + 1)}
        />
      </div>
      <p className="border-t border-border px-2.5 py-1.5 text-caption text-muted-foreground">
        Click to choose, double-click to open.
      </p>
    </div>
  );
};
