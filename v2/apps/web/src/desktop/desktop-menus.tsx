import type { DesktopMenuAction } from "@mos/ui/components/desktop-context-menu";
import {
  AppWindow,
  ArrowUpRight,
  ClipboardPaste,
  Eye,
  FolderPlus,
  Grid2X2,
  Image,
  Info,
  LayoutGrid,
  ListFilter,
  Monitor,
  Pencil,
  Scissors,
  Settings2,
  Trash2,
} from "lucide-react";

import { desktopKeys, sizeKeys, sortKeys } from "./desktop-keys";
import type { DesktopItem } from "./icon-layout";
import type { DesktopItems } from "./item-actions";

export type DesktopSurfaceActions = {
  readonly newApp: () => void;
  readonly wallpaper: () => void;
  readonly settings: () => void;
  readonly files: () => void;
  readonly showDesktop: () => void;
  readonly hiddenWindows: boolean;
};

export const backgroundMenu = (model: DesktopItems, actions: DesktopSurfaceActions): readonly DesktopMenuAction[][] => [
  [
    {
      id: "new-folder",
      label: "New folder",
      icon: <FolderPlus />,
      shortcut: desktopKeys.newFolder.display,
      onSelect: model.newFolder,
    },
    {
      id: "new-app",
      label: "New app",
      icon: <AppWindow />,
      shortcut: desktopKeys.newApp.display,
      onSelect: actions.newApp,
    },
  ],
  [
    {
      id: "tidy",
      label: "Tidy up",
      icon: <Grid2X2 />,
      shortcut: desktopKeys.tidy.display,
      onSelect: () => model.tidy(),
    },
    {
      id: "sort",
      label: "Sort by",
      icon: <ListFilter />,
      shortcut: "→",
      value: model.desktop.sortBy,
      choices: sortKeys.map(({ id, label, key }) => ({
        id,
        label,
        shortcut: key.display,
        onSelect: () => model.tidy(id),
      })),
    },
    {
      id: "size",
      label: "Icon size",
      icon: <LayoutGrid />,
      shortcut: "→",
      value: model.desktop.iconSize,
      choices: sizeKeys.map(({ id, label, key }) => ({
        id,
        label,
        shortcut: key.display,
        onSelect: () => model.update({ iconSize: id }),
      })),
    },
  ],
  [
    {
      id: "wallpaper",
      label: "Change wallpaper…",
      icon: <Image />,
      shortcut: desktopKeys.wallpaper.display,
      onSelect: actions.wallpaper,
    },
    {
      id: "toggle-icons",
      label: model.desktop.showIcons ? "Hide desktop icons" : "Show desktop icons",
      icon: <Eye />,
      shortcut: desktopKeys.showIcons.display,
      onSelect: () => model.update({ showIcons: !model.desktop.showIcons }),
    },
    {
      id: "toggle-windows",
      label: actions.hiddenWindows ? "Restore windows" : "Show desktop",
      icon: <Monitor />,
      shortcut: desktopKeys.showDesktop.display,
      onSelect: actions.showDesktop,
    },
    {
      id: "open-files",
      label: "Open in Files",
      icon: <ArrowUpRight />,
      shortcut: desktopKeys.files.display,
      onSelect: actions.files,
    },
  ],
  [
    {
      id: "paste",
      label: "Paste",
      icon: <ClipboardPaste />,
      shortcut: desktopKeys.paste.display,
      disabled: model.cut.length === 0,
      onSelect: () => model.paste(),
    },
    {
      id: "display-settings",
      label: "Desktop settings…",
      icon: <Settings2 />,
      shortcut: desktopKeys.settings.display,
      onSelect: actions.settings,
    },
  ],
];

export const itemMenu = (item: DesktopItem, model: DesktopItems): readonly DesktopMenuAction[][] => [
  [
    {
      id: "open",
      label: "Open",
      icon: <ArrowUpRight />,
      shortcut: desktopKeys.open.display,
      onSelect: () => model.open(item),
    },
    {
      id: "rename",
      label: "Rename",
      icon: <Pencil />,
      shortcut: desktopKeys.rename.display,
      onSelect: () => model.edit(item.id),
    },
    {
      id: "info",
      label: "Get info",
      icon: <Info />,
      shortcut: desktopKeys.info.display,
      onSelect: () => model.showPanel({ kind: "info", item }),
    },
  ],
  [
    ...(item.kind === "app"
      ? [
          {
            id: "cut",
            label: "Cut shortcut",
            icon: <Scissors />,
            shortcut: desktopKeys.cut.display,
            onSelect: () => model.copy(item),
          },
        ]
      : []),
    {
      id: "trash",
      label: "Move to Trash",
      icon: <Trash2 />,
      shortcut: desktopKeys.trash.display,
      danger: true,
      onSelect: () => model.showPanel({ kind: "trash", item }),
    },
  ],
];
