import type { FileEntry } from "@mos/contracts";
import { Breadcrumb } from "@mos/ui/components/breadcrumb";
import { IconButton } from "@mos/ui/components/icon-button";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { computerIcon } from "../labels";
import { useWorld } from "../world";
import { FileView } from "./file-view";
import { FolderView } from "./folder-view";
import { LoadingState } from "./loading";
import { crumbsFor, homePath, parentOf } from "./paths";
import { FilesPlaces } from "./places";
import { FileProblem } from "./problem";
import { FolderTools } from "./toolbar";
import { togglePreview } from "./view-state";
import { useDelayed, useFileQuery, useFiles } from "./use-files";

type Trail = { readonly back: readonly string[]; readonly forward: readonly string[] };

type FilesBrowserProps = {
  readonly path: string;
  readonly onNavigate: (path: string) => void;
  readonly onOpenFile?: (entry: FileEntry) => void;
  readonly showPlaces?: boolean;
};

const PathBar = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex h-9.5 shrink-0 items-center gap-1 border-b border-border px-3">{children}</div>
);

export const FilesBrowser = ({ path, onNavigate, onOpenFile, showPlaces = true }: FilesBrowserProps) => {
  const files = useFiles();
  const world = useWorld();
  const here = world.computers.find((computer) => computer.isThisComputer);
  const [trail, setTrail] = useState<Trail>({ back: [], forward: [] });
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const target = useFileQuery(`stat:${path}`, () => files.stat({ path }));
  const slow = useDelayed(target.result === undefined, 200);

  const go = (next: string, nextTrail: Trail) => {
    setTrail(nextTrail);
    setQuery("");
    onNavigate(next);
  };
  const open = (next: string) => {
    if (next !== path) go(next, { back: [...trail.back, path].slice(-50), forward: [] });
  };
  const back = () => {
    const previous = trail.back.at(-1);
    if (previous !== undefined) go(previous, { back: trail.back.slice(0, -1), forward: [path, ...trail.forward] });
  };
  const forward = () => {
    const next = trail.forward[0];
    if (next !== undefined) go(next, { back: [...trail.back, path], forward: trail.forward.slice(1) });
  };
  const up = () => {
    const parent = parentOf(path);
    if (parent !== null) open(parent);
  };

  const entry = target.result?.ok ? target.result.value : undefined;
  const crumbs = crumbsFor(entry?.path ?? path).map((crumb) => ({
    key: crumb.path,
    label: crumb.path === homePath && here ? here.name : crumb.label,
    ...(crumb.path === homePath && here ? { icon: computerIcon(here) } : {}),
    onSelect: () => open(crumb.path),
  }));

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const command = event.metaKey || event.ctrlKey;
    if (command && event.shiftKey && event.key.toLowerCase() === "p" && entry?.kind === "folder") {
      event.preventDefault();
      togglePreview();
    } else if (command && event.key.toLowerCase() === "f" && entry?.kind === "folder") {
      event.preventDefault();
      search.current?.focus();
    } else if (command && event.key === "[") {
      event.preventDefault();
      back();
    } else if (command && event.key === "]") {
      event.preventDefault();
      forward();
    }
  };

  let body: ReactNode;
  if (target.result === undefined) body = slow ? <LoadingState /> : null;
  else if (!target.result.ok) {
    body = <FileProblem code={target.result.error} subject="folder" onRetry={target.reload} />;
  } else if (target.result.value.kind === "folder") {
    body = (
      <FolderView
        key={target.result.value.path}
        folder={target.result.value}
        query={query}
        onNavigate={open}
        onUp={up}
        {...(onOpenFile ? { onOpenFile } : {})}
      />
    );
  } else if (target.result.value.kind === "symlink") {
    body = <FileProblem code="not-allowed" subject="file" />;
  } else {
    body = <FileView key={target.result.value.path} entry={target.result.value} onClose={up} />;
  }

  return (
    <div
      data-files-browser=""
      onKeyDown={onKeyDown}
      className="flex size-full min-h-0 min-w-0 flex-col bg-background text-body text-foreground"
    >
      <PathBar>
        <IconButton size="sm" label="Back ⌘[" icon={<ArrowLeft />} onClick={back} />
        <IconButton size="sm" label="Forward ⌘]" icon={<ArrowRight />} onClick={forward} />
        <span className="ml-1 flex min-w-0 flex-1">
          <Breadcrumb label="Folder path" items={crumbs} />
        </span>
        {entry?.kind === "folder" ? <FolderTools query={query} onQuery={setQuery} searchRef={search} /> : null}
      </PathBar>
      <div className="flex min-h-0 flex-1">
        {showPlaces && files.availability === "available" ? <FilesPlaces path={path} onOpen={open} /> : null}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{body}</div>
      </div>
    </div>
  );
};
