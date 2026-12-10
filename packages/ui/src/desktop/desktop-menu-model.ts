import type { DesktopIconSize, DesktopSortKey } from "@matrix-os/contracts";
import { NEW_FOLDER_SHORTCUT, OPEN_IN_NEW_WINDOW_SHORTCUT } from "../studio/model/shortcuts.js";

/**
 * The one menu model for Desktop app icons, the dock, the launcher and the
 * Desktop background (spec 2787 D-1, D-3). Renderers only draw it; which items
 * exist and in what order is decided here, so the three surfaces cannot drift.
 */
export type DesktopMenuItem =
  | { kind: "action"; id: string; label: string; shortcut?: string; disabled?: boolean; danger?: boolean; onSelect: () => void }
  | { kind: "radio"; id: string; label: string; checked: boolean; onSelect: () => void }
  | { kind: "submenu"; id: string; label: string; items: DesktopMenuItem[] }
  | { kind: "separator"; id: string };

/**
 * Shortcuts follow Hamed's L7.1 decision (Dec 10, superseding program decision 41): ⌘⇧N is New agent session, so New
 * folder is ⌘⌥N and Open in new window ⌘⌥O (Studio's shared L7.1 tokens). Tokens, shown per platform by
 * `formatShortcut` (⌘⌥N on macOS, Ctrl+Alt+N elsewhere).
 */
export const DESKTOP_MENU_SHORTCUTS = Object.freeze({
  openInNewWindow: OPEN_IN_NEW_WINDOW_SHORTCUT,
  fullScreen: "Mod+Shift+F",
  getInfo: "Mod+I",
  newFolder: NEW_FOLDER_SHORTCUT,
  paste: "Mod+V",
});

export interface AppMenuHandlers {
  open: () => void;
  openInNewWindow?: () => void;
  fullScreen?: () => void;
  /** Shown only on Electron, where the app can be installed to the Mac. */
  installToMac?: () => void;
  /** WS-11 share flow; hidden until it exists. */
  share?: () => void;
  rename?: () => void;
  changeIcon?: () => void;
  getInfo?: () => void;
  /** A2 folders; hidden until then. */
  moveToFolder?: DesktopMenuItem[];
  remove?: () => void;
  /** WS-8 `UninstallDialog`; hidden until it exists. */
  uninstall?: () => void;
}

function compact(groups: DesktopMenuItem[][]): DesktopMenuItem[] {
  const filled = groups.filter((group) => group.length > 0);
  return filled.flatMap((group, index) => index === 0 ? group : [{ kind: "separator", id: `separator-${index}` } as const, ...group]);
}

function action(
  id: string,
  label: string,
  onSelect: (() => void) | undefined,
  extra: { shortcut?: string; danger?: boolean; disabled?: boolean } = {},
): DesktopMenuItem[] {
  return onSelect ? [{ kind: "action", id, label, onSelect, ...extra }] : [];
}

export function buildAppMenuItems(appName: string, handlers: AppMenuHandlers): DesktopMenuItem[] {
  return compact([
    [
      ...action("open", "Open", handlers.open),
      ...action("open-new-window", "Open in new window", handlers.openInNewWindow, { shortcut: DESKTOP_MENU_SHORTCUTS.openInNewWindow }),
      ...action("full-screen", "Full screen", handlers.fullScreen, { shortcut: DESKTOP_MENU_SHORTCUTS.fullScreen }),
    ],
    [
      ...action("install-to-mac", "Install to Mac", handlers.installToMac),
      ...action("share", "Share…", handlers.share),
    ],
    [
      ...action("rename", "Rename", handlers.rename),
      ...action("change-icon", "Change icon…", handlers.changeIcon),
      ...action("get-info", "Get info", handlers.getInfo, { shortcut: DESKTOP_MENU_SHORTCUTS.getInfo }),
    ],
    handlers.moveToFolder && handlers.moveToFolder.length > 0
      ? [{ kind: "submenu", id: "move-to-folder", label: "Move to folder", items: handlers.moveToFolder }]
      : [],
    [
      ...action("remove", `Remove ${appName} from Desktop`, handlers.remove),
      ...action("uninstall", "Uninstall from Matrix…", handlers.uninstall, { danger: true }),
    ],
  ]);
}

export const DESKTOP_SORT_LABELS: Readonly<Record<DesktopSortKey, string>> = {
  name: "Name",
  kind: "Kind",
  dateAdded: "Date added",
  dateOpened: "Date opened",
};

export const DESKTOP_ICON_SIZE_LABELS: Readonly<Record<DesktopIconSize, string>> = {
  s: "Small",
  m: "Medium",
  l: "Large",
};

export interface DesktopBackgroundMenuHandlers {
  newFolder?: () => void;
  newApp?: () => void;
  tidy?: () => void;
  /** Sort and icon size need the persisted Desktop preferences (flag on). */
  preferences?: {
    sortBy: DesktopSortKey | null;
    iconSize: DesktopIconSize;
    showIcons: boolean;
    sort: (key: DesktopSortKey) => void;
    setIconSize: (size: DesktopIconSize) => void;
    setShowIcons: (show: boolean) => void;
  };
  changeBackground?: () => void;
  openInFiles?: () => void;
  /** Present only where a paste target exists; disabled when the clipboard is empty. */
  paste?: { available: boolean; onSelect: () => void };
  displaySettings?: () => void;
}

export function buildDesktopBackgroundMenuItems(handlers: DesktopBackgroundMenuHandlers): DesktopMenuItem[] {
  const preferences = handlers.preferences;
  return compact([
    [
      ...action("new-folder", "New folder", handlers.newFolder, { shortcut: DESKTOP_MENU_SHORTCUTS.newFolder }),
      ...action("new-app", "New app", handlers.newApp),
    ],
    [
      ...action("tidy", "Tidy up", handlers.tidy),
      ...(preferences ? [
        {
          kind: "submenu",
          id: "sort-by",
          label: "Sort by",
          items: (Object.keys(DESKTOP_SORT_LABELS) as DesktopSortKey[]).map((key) => ({
            kind: "radio",
            id: `sort-${key}`,
            label: DESKTOP_SORT_LABELS[key],
            checked: preferences.sortBy === key,
            onSelect: () => preferences.sort(key),
          } as const)),
        } as const,
        {
          kind: "submenu",
          id: "icon-size",
          label: "Icon size",
          items: (Object.keys(DESKTOP_ICON_SIZE_LABELS) as DesktopIconSize[]).map((size) => ({
            kind: "radio",
            id: `icon-size-${size}`,
            label: DESKTOP_ICON_SIZE_LABELS[size],
            checked: preferences.iconSize === size,
            onSelect: () => preferences.setIconSize(size),
          } as const)),
        } as const,
      ] : []),
    ],
    [
      ...action("change-background", "Change background…", handlers.changeBackground),
      ...(preferences
        ? action(
          "toggle-icons",
          preferences.showIcons ? "Hide desktop icons" : "Show desktop icons",
          () => preferences.setShowIcons(!preferences.showIcons),
        )
        : []),
      ...action("open-in-files", "Open in Files", handlers.openInFiles),
    ],
    [
      ...(handlers.paste
        ? action("paste", "Paste", handlers.paste.onSelect, { shortcut: DESKTOP_MENU_SHORTCUTS.paste, disabled: !handlers.paste.available })
        : []),
      ...action("display-settings", "Display settings", handlers.displaySettings),
    ],
  ]);
}

/** Icon tile edge in px per size preference (the M size is today's 48 px tile). */
export const DESKTOP_ICON_TILE_PX: Readonly<Record<DesktopIconSize, number>> = { s: 40, m: 48, l: 60 };
