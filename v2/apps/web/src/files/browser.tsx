import type { FileEntry, ListFilesResult } from "@mos/contracts";
import { Breadcrumb } from "@mos/ui/components/breadcrumb";
import { IconButton } from "@mos/ui/components/icon-button";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { computerIcon } from "../labels";
import { arrangeKey } from "./arrange";
import { FilesScope, useFileComputer } from "./computer";
import { editorGroupLimit } from "./editor-groups";
import { FileView } from "./file-view";
import { FolderView } from "./folder-view";
import { LoadingState } from "./loading";
import { computerOf, plainPath, crumbsFor, homePath, parentOf } from "./paths";
import { FilesPlaces } from "./places";
import { FileProblem } from "./problem";
import { knownEntry } from "./query-cache";
import { RightPane } from "./right-pane";
import { FolderTools } from "./toolbar";
import { listKey, useDelayed, useEntry, useFiles, usePeek } from "./use-files";
import { arrangementFor, layoutFor, rememberedSelection, togglePreview, useFilesPrefs } from "./view-state";

type Trail = { readonly back: readonly string[]; readonly forward: readonly string[] };
type Picked = { readonly folder: string; readonly entry: FileEntry | undefined };

type FilesBrowserProps = {
  readonly path: string;
  readonly onNavigate: (path: string) => void;
  readonly onOpenInTab?: (entry: FileEntry) => void;
  readonly showPlaces?: boolean;
};

const PathBar = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex h-9.5 shrink-0 items-center gap-1 border-b border-border px-3">{children}</div>
);

const itemCount = (listing: ListFilesResult | undefined) =>
  listing ? `${listing.total} ${listing.total === 1 ? "item" : "items"}` : undefined;

export const FilesBrowser = (props: FilesBrowserProps) => {
  const id = computerOf(props.path);
  const computer = useFileComputer(props.path);
  return (
    <FilesScope value={id}>
      <Browser key={id ? id + computer?.reachability : "local"} {...props} />
    </FilesScope>
  );
};

const Browser = ({ path, onNavigate, onOpenInTab, showPlaces = true }: FilesBrowserProps) => {
  const files = useFiles();
  const prefs = useFilesPrefs();
  const here = useFileComputer(path);
  const [trail, setTrail] = useState<Trail>({ back: [], forward: [] });
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Picked>({ folder: path, entry: undefined });
  const [editors, setEditors] = useState<readonly string[]>([]);
  const [lastFolder, setLastFolder] = useState<FileEntry | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const target = useEntry(path);
  const listing = usePeek<ListFilesResult>(listKey(path, prefs.hidden));
  const resolved = target.result ? (target.result.ok ? target.result.value : undefined) : knownEntry(path);
  const pending = resolved === undefined && target.result === undefined;
  const slow = useDelayed(pending, 300);
  const entry = resolved ?? (pending && lastFolder ? lastFolder : undefined);
  if (resolved?.kind === "folder" && resolved !== lastFolder) setLastFolder(resolved);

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
  const openBeside = (file: FileEntry) =>
    setEditors((current) => (current.includes(file.path) ? current : [...current, file.path].slice(-editorGroupLimit)));
  const closeEditor = (closed: string) => setEditors((current) => current.filter((item) => item !== closed));

  const crumbs = crumbsFor(entry?.path ?? path).map((crumb) => ({
    key: crumb.path,
    label: plainPath(crumb.path) === homePath && here ? here.name : crumb.label,
    ...(plainPath(crumb.path) === homePath && here ? { icon: computerIcon(here) } : {}),
    onSelect: () => open(crumb.path),
  }));
  const folder = entry?.kind === "folder" ? entry : undefined;
  const candidate =
    picked.folder === folder?.path ? picked.entry : knownEntry(rememberedSelection(folder?.path ?? path) ?? "");
  const selected = candidate && parentOf(candidate.path) === folder?.path ? candidate : undefined;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const command = event.metaKey || event.ctrlKey;
    if (folder && arrangeKey(event, folder.path, arrangementFor(prefs, folder.path))) return;
    if (command && event.shiftKey && event.key.toLowerCase() === "p" && folder) {
      event.preventDefault();
      togglePreview();
    } else if (command && event.key.toLowerCase() === "f" && folder) {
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
  if (entry === undefined) {
    body =
      target.result && !target.result.ok ? (
        <FileProblem code={target.result.error} subject="folder" onRetry={target.reload} />
      ) : slow ? (
        <LoadingState />
      ) : null;
  } else if (entry.kind === "symlink") body = <FileProblem code="not-allowed" subject="file" />;
  else if (entry.kind === "file") body = <FileView key={entry.path} entry={entry} onClose={up} />;
  else {
    body = (
      <FolderView
        key={entry.path}
        folder={entry}
        query={query}
        onNavigate={open}
        onOpenFile={openBeside}
        {...(onOpenInTab ? { onOpenInTab } : {})}
        onSelected={(next) => setPicked({ folder: entry.path, entry: next })}
        onUp={up}
      />
    );
  }

  return (
    <div
      data-files-browser=""
      onKeyDown={onKeyDown}
      className="@container/browser flex size-full min-h-0 min-w-0 flex-col bg-background text-body text-foreground"
    >
      <PathBar>
        <IconButton size="sm" label="Back ⌘[" icon={<ArrowLeft />} onClick={back} />
        <IconButton size="sm" label="Forward ⌘]" icon={<ArrowRight />} onClick={forward} />
        <span className="ml-1 flex min-w-0 flex-1">
          <Breadcrumb label="Folder path" items={crumbs} />
        </span>
        {folder ? <FolderTools folder={folder} query={query} onQuery={setQuery} searchRef={search} /> : null}
      </PathBar>
      <div className="flex min-h-0 flex-1">
        {showPlaces && files.availability === "available" ? (
          <FilesPlaces path={path} onOpen={open} onComputer={onNavigate} />
        ) : null}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{body}</div>
        {folder ? (
          <RightPane
            folder={folder}
            selected={selected}
            summary={itemCount(listing?.ok ? listing.value : undefined)}
            editors={editors}
            previewing={layoutFor(prefs, folder.path) !== "columns"}
            onCloseEditor={closeEditor}
            onOpen={(item) => (item.kind === "folder" ? open(item.path) : openBeside(item))}
          />
        ) : null}
      </div>
    </div>
  );
};
