import { computerOf } from "./paths";
import type { FileEntry } from "@mos/contracts";
import type { FileMenuItem } from "@mos/ui/components/file-context-menu";
import {
  AppWindow,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Download,
  Eye,
  EyeOff,
  ExternalLink,
  FilePlus,
  FolderOpen,
  FolderPlus,
  Link,
  PanelRightOpen,
  Pencil,
  Search,
  Trash2,
  Upload,
} from "lucide-react";

export type MenuActions = {
  readonly open: (entry: FileEntry) => void;
  readonly openInTab?: (entry: FileEntry) => void;
  readonly openWithSystem: (entry: FileEntry) => void;
  readonly quickLook: (entry: FileEntry) => void;
  readonly rename: (entry: FileEntry) => void;
  readonly duplicate: (entry: FileEntry) => void;
  readonly copy: (entry: FileEntry) => void;
  readonly paste: (folder: string) => void;
  readonly canPaste: boolean;
  readonly download: (entry: FileEntry) => void;
  readonly reveal: (entry: FileEntry) => void;
  readonly copyPath: (entry: FileEntry) => void;
  readonly trash: (entry: FileEntry) => void;
  readonly create: (kind: "file" | "folder") => void;
  readonly upload: () => void;
  readonly hidden: boolean;
  readonly toggleHidden: () => void;
  readonly revealLabel: string;
};

const entryGroups = (entry: FileEntry, actions: MenuActions): FileMenuItem[][] => {
  const file = entry.kind === "file";
  const openInTab = actions.openInTab;
  return [
    [
      {
        id: "open",
        label: "Open",
        icon: file ? <PanelRightOpen /> : <FolderOpen />,
        shortcut: "⌘↓",
        onSelect: () => actions.open(entry),
      },
      ...(file && openInTab
        ? [
            {
              id: "tab",
              label: "Open in its own tab",
              icon: <AppWindow />,
              shortcut: "⌥⌘↓",
              onSelect: () => openInTab(entry),
            },
          ]
        : []),
      ...(file
        ? [
            {
              id: "system",
              label: "Open in default app",
              icon: <ExternalLink />,
              shortcut: "⇧⌘O",
              onSelect: () => actions.openWithSystem(entry),
            },
            {
              id: "look",
              label: "Quick Look",
              icon: <Search />,
              shortcut: "Space",
              onSelect: () => actions.quickLook(entry),
            },
          ]
        : []),
    ],
    [
      { id: "rename", label: "Rename…", icon: <Pencil />, shortcut: "↵", onSelect: () => actions.rename(entry) },
      {
        id: "duplicate",
        label: "Duplicate",
        icon: <CopyPlus />,
        shortcut: "⌘D",
        onSelect: () => actions.duplicate(entry),
      },
      { id: "copy", label: "Copy", icon: <Copy />, shortcut: "⌘C", onSelect: () => actions.copy(entry) },
      ...(entry.kind === "folder" && actions.canPaste
        ? [
            {
              id: "paste",
              label: "Paste into folder",
              icon: <ClipboardPaste />,
              shortcut: "⇧⌘V",
              onSelect: () => actions.paste(entry.path),
            },
          ]
        : []),
    ],
    [
      {
        id: "download",
        label: "Save a copy…",
        icon: <Download />,
        shortcut: "⇧⌘S",
        onSelect: () => actions.download(entry),
      },
      {
        id: "reveal",
        label: actions.revealLabel,
        icon: <FolderOpen />,
        shortcut: "⌥⌘R",
        onSelect: () => actions.reveal(entry),
      },
      { id: "path", label: "Copy path", icon: <Link />, shortcut: "⌥⌘C", onSelect: () => actions.copyPath(entry) },
    ],
    [
      {
        id: "trash",
        label: "Move to Trash",
        icon: <Trash2 />,
        shortcut: "⌘⌫",
        tone: "danger",
        onSelect: () => actions.trash(entry),
      },
    ],
  ];
};

const folderGroups = (folder: FileEntry, actions: MenuActions): FileMenuItem[][] => [
  [
    { id: "new-file", label: "New file", icon: <FilePlus />, shortcut: "⌘N", onSelect: () => actions.create("file") },
    {
      id: "new-folder",
      label: "New folder",
      icon: <FolderPlus />,
      shortcut: "⇧⌘N",
      onSelect: () => actions.create("folder"),
    },
    { id: "upload", label: "Add files…", icon: <Upload />, shortcut: "⌘U", onSelect: actions.upload },
  ],
  actions.canPaste
    ? [
        {
          id: "paste",
          label: "Paste",
          icon: <ClipboardPaste />,
          shortcut: "⌘V",
          onSelect: () => actions.paste(folder.path),
        },
      ]
    : [],
  [
    {
      id: "hidden",
      label: actions.hidden ? "Hide hidden files" : "Show hidden files",
      icon: actions.hidden ? <EyeOff /> : <Eye />,
      shortcut: "⇧⌘.",
      onSelect: actions.toggleHidden,
    },
    {
      id: "reveal",
      label: actions.revealLabel,
      icon: <FolderOpen />,
      shortcut: "⌥⌘R",
      onSelect: () => actions.reveal(folder),
    },
    { id: "path", label: "Copy path", icon: <Link />, shortcut: "⌥⌘C", onSelect: () => actions.copyPath(folder) },
  ],
];

export const menuGroups = (target: FileEntry | null, folder: FileEntry, actions: MenuActions) => {
  const groups =
    target === null || target.path === folder.path ? folderGroups(folder, actions) : entryGroups(target, actions);
  if (!computerOf(folder.path)) return groups;
  return groups.map((group) =>
    group.filter(
      (item) => item.id !== "system" && item.id !== "reveal" && (item.id !== "download" || target?.kind === "file"),
    ),
  );
};
