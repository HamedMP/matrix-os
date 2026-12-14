import type { FileEntry } from "@mos/contracts";
import { FileNameInput } from "@mos/ui/components/file-name-input";
import { useState, type KeyboardEvent, type MouseEvent } from "react";

import { entryAt, useFileDrop } from "./drag-drop";
import { copiedEntries, copyEntries, useCopiedEntries } from "./file-clipboard";
import {
  copyPath,
  createEntry,
  downloadEntry,
  duplicateEntry,
  renameEntry,
  revealEntry,
  transferEntries,
  trashEntries,
  uploadFiles,
} from "./file-ops";
import { menuGroups } from "./entry-menu";
import { computerOf } from "./paths";
import { pickFiles } from "./pick-files";
import { TrashDialog } from "./trash-dialog";
import { useFiles } from "./use-files";
import { toggleHidden, useFilesPrefs } from "./view-state";

type FolderActionsInput = {
  readonly folder: FileEntry;
  readonly selected: FileEntry | undefined;
  readonly select: (entry: FileEntry | undefined) => void;
  readonly open: (entry: FileEntry) => void;
  readonly openInTab?: (entry: FileEntry) => void;
  readonly quickLook: (entry: FileEntry) => void;
};

const revealLabels = { darwin: "Show in Finder", win32: "Show in Explorer", linux: "Show in file manager" } as const;

const revealLabel = () => revealLabels[window.matrixDesktop?.platform ?? "linux"];

export const useFolderActions = ({ folder, selected, select, open, openInTab, quickLook }: FolderActionsInput) => {
  const files = useFiles();
  const prefs = useFilesPrefs();
  const copied = useCopiedEntries();
  const [editing, setEditing] = useState<string | null>(null);
  const [trashing, setTrashing] = useState<readonly FileEntry[]>([]);
  const [target, setTarget] = useState<FileEntry | null>(null);

  const reselect = (entry: FileEntry | null) => {
    if (entry) requestAnimationFrame(() => select(entry));
  };
  const create = (kind: "file" | "folder") =>
    void createEntry(files, folder.path, kind).then((entry) => {
      if (!entry) return;
      reselect(entry);
      setEditing(entry.path);
    });
  const paste = (into: string, mode: "copy" | "move" = "copy") => {
    const paths = copiedEntries();
    if (paths.length > 0) void transferEntries(files, paths, into, mode);
  };
  const upload = (picked: readonly File[], into = folder.path) => {
    if (picked.length === 0) return;
    void uploadFiles(files, into, picked).then((added) => {
      if (into === folder.path) reselect(added.at(-1) ?? null);
    });
  };

  const rename = (entry: FileEntry, name: string) => {
    setEditing(null);
    void renameEntry(files, entry, name).then(reselect);
  };
  const editorFor = (entry: FileEntry, layout: "row" | "tile" = "row") =>
    editing === entry.path ? (
      <FileNameInput
        label={`Rename ${entry.name}`}
        initial={entry.name}
        folder={entry.kind === "folder"}
        layout={layout}
        onCommit={(name) => rename(entry, name)}
        onCancel={() => setEditing(null)}
      />
    ) : undefined;

  const actions = {
    open,
    ...(openInTab ? { openInTab } : {}),
    openWithSystem: (entry: FileEntry) => void files.openWithSystem({ path: entry.path }),
    quickLook,
    rename: (entry: FileEntry) => setEditing(entry.path),
    duplicate: (entry: FileEntry) => void duplicateEntry(files, entry).then(reselect),
    copy: (entry: FileEntry) => copyEntries([entry.path]),
    paste: (into: string) => paste(into),
    canPaste: copied.length > 0 && copied.every((path) => computerOf(path) === computerOf(folder.path)),
    download: (entry: FileEntry) => void downloadEntry(files, entry),
    reveal: (entry: FileEntry) => void revealEntry(files, entry),
    copyPath: (entry: FileEntry) => void copyPath(entry),
    trash: (entry: FileEntry) => setTrashing([entry]),
    create,
    upload: () => void pickFiles().then((picked) => upload(picked)),
    hidden: prefs.hidden,
    toggleHidden,
    revealLabel: revealLabel(),
  };

  const drop = useFileDrop(folder.path, {
    onTransfer: (paths, into, mode) => void transferEntries(files, paths, into, mode),
    onUpload: (picked, into) => upload(picked, into),
  });

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const command = event.metaKey || event.ctrlKey;
    if (!command || event.defaultPrevented) return;
    const key = event.code.startsWith("Key") ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
    const { shiftKey: shift, altKey: alt } = event;
    const run = (action: () => void) => {
      event.preventDefault();
      event.stopPropagation();
      action();
    };
    const subject = selected ?? folder;
    if (key === "n" && !alt) run(() => create(shift ? "folder" : "file"));
    else if ((key === "." || event.code === "Period") && shift) run(toggleHidden);
    else if (key === "u" && !shift && !alt) run(actions.upload);
    else if (key === "v" && shift && !alt) run(() => (selected?.kind === "folder" ? paste(selected.path) : undefined));
    else if (key === "v" && !shift) run(() => paste(folder.path, alt ? "move" : "copy"));
    else if (key === "r" && alt && !shift) run(() => actions.reveal(subject));
    else if (key === "c" && alt && !shift) run(() => actions.copyPath(subject));
    else if (!selected) return;
    else if (key === "o" && shift && !alt)
      run(() => (selected.kind === "file" ? actions.openWithSystem(selected) : undefined));
    else if (key === "s" && shift && !alt) run(() => actions.download(selected));
    else if (event.key === "ArrowDown" && alt && !shift && openInTab)
      run(() => (selected.kind === "file" ? openInTab(selected) : undefined));
    else if (shift || alt) return;
    else if (key === "backspace" || key === "delete") run(() => setTrashing([selected]));
    else if (key === "d") run(() => actions.duplicate(selected));
    else if (key === "c") run(() => actions.copy(selected));
  };

  const onTarget = (event: MouseEvent<HTMLElement>) => {
    const entry = entryAt(event.target) ?? null;
    if (entry) select(entry);
    setTarget(entry);
  };

  const dialog = (
    <TrashDialog
      entries={trashing}
      onCancel={() => setTrashing([])}
      onConfirm={(entries) => {
        setTrashing([]);
        void trashEntries(files, entries).then((done) => {
          if (done && entries.some((entry) => entry.path === selected?.path)) select(undefined);
        });
      }}
    />
  );

  return {
    editing,
    startRename: (entry: FileEntry) => setEditing(entry.path),
    editorFor,
    onKeyDown,
    menu: { groups: menuGroups(target, folder, actions), onTarget },
    drop,
    dialog,
  };
};

export type FolderActions = ReturnType<typeof useFolderActions>;
