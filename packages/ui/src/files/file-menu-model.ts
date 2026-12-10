import type { DesktopMenuItem } from "../desktop/desktop-menu-model";

/**
 * The Files right-click menu (spec 2787 F-11), in Figma 36.6 order. Items whose
 * interface is missing (WS-5 Ask agent, WS-1 Terminal here, WS-11 Share link,
 * compress/extract jobs) are simply absent.
 */
export interface FileMenuHandlers {
  open?: () => void;
  openWith?: DesktopMenuItem[];
  askAgent?: () => void;
  /** "Ask agent about this file" / "this folder" / "these 3 items" (36.6). */
  askAgentLabel?: string;
  /** WS-1 Terminal at the folder (36.6 "Open terminal here"). */
  openTerminal?: () => void;
  compress?: () => void;
  extract?: () => void;
  duplicate?: () => void;
  rename?: () => void;
  /** Several selected: batch rename instead of rename. */
  batchRename?: () => void;
  tags?: DesktopMenuItem[];
  /** F-9 copy and move to another computer. */
  copyTo?: DesktopMenuItem[];
  moveTo?: DesktopMenuItem[];
  shareLink?: () => void;
  versionHistory?: () => void;
  copyPath?: () => void;
  trash?: () => void;
}

const act = (id: string, label: string, onSelect: (() => void) | undefined, extra: { danger?: boolean; shortcut?: string } = {}): DesktopMenuItem[] =>
  onSelect ? [{ kind: "action", id, label, onSelect, ...extra }] : [];

export function buildFileMenuItems(handlers: FileMenuHandlers): DesktopMenuItem[] {
  const groups: DesktopMenuItem[][] = [
    [
      ...act("open", "Open", handlers.open),
      ...(handlers.openWith && handlers.openWith.length > 0 ? [{ kind: "submenu", id: "open-with", label: "Open with", items: handlers.openWith } as const] : []),
      ...act("ask-agent", handlers.askAgentLabel ?? "Ask agent", handlers.askAgent),
      ...act("open-terminal", "Open terminal here", handlers.openTerminal),
    ],
    [
      ...act("compress", "Compress", handlers.compress),
      ...act("extract", "Extract", handlers.extract),
      ...act("duplicate", "Duplicate", handlers.duplicate),
      ...(handlers.copyTo && handlers.copyTo.length > 0 ? [{ kind: "submenu", id: "copy-to", label: "Copy to", items: handlers.copyTo } as const] : []),
      ...(handlers.moveTo && handlers.moveTo.length > 0 ? [{ kind: "submenu", id: "move-to", label: "Move to", items: handlers.moveTo } as const] : []),
      ...act("rename", "Rename", handlers.rename),
      ...act("batch-rename", "Rename…", handlers.batchRename),
      ...(handlers.tags && handlers.tags.length > 0 ? [{ kind: "submenu", id: "tags", label: "Tags", items: handlers.tags } as const] : []),
    ],
    [
      ...act("share-link", "Share link…", handlers.shareLink),
      ...act("version-history", "Version history", handlers.versionHistory),
      ...act("copy-path", "Copy path", handlers.copyPath),
    ],
    act("trash", "Move to Trash", handlers.trash, { danger: true, shortcut: "Mod+Backspace" }),
  ];
  return groups.filter((group) => group.length > 0)
    .flatMap((group, index) => index === 0 ? group : [{ kind: "separator", id: `file-separator-${index}` } as const, ...group]);
}
