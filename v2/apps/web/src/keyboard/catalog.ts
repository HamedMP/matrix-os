import type { BindingGroup, Bindings } from "./modifiers";

export type ShortcutScope =
  | "everywhere"
  | "terminal"
  | "copy"
  | "find"
  | "confirm"
  | "files"
  | "chat"
  | "apps"
  | "folder-picker"
  | "new-project"
  | "new-session-menu"
  | "session-tree";

export type Shortcut = {
  readonly id: string;
  readonly label: string;
  readonly keys: readonly string[];
  readonly scope?: ShortcutScope;
  readonly shadows?: string;
};

export type ShortcutGroup = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly modifierGroup: BindingGroup | null;
  readonly shortcuts: readonly Shortcut[];
};

export const modifierNames: Readonly<Record<string, string>> = {
  "⌘": "Command",
  "⌥": "Option",
  "⌃": "Control",
  "⇧": "Shift",
};

export const describeModifier = (modifier: string) =>
  `${modifier} ${[...modifier].map((key) => modifierNames[key] ?? key).join(" ")}`;

const closeOwner = (bindings: Bindings, modifier: string) =>
  bindings.place === modifier ? "close-place" : bindings.session === modifier ? "close-session" : undefined;

const shadowing = (bindings: Bindings, modifier: string) => {
  const owner = closeOwner(bindings, modifier);
  return owner ? { shadows: owner } : {};
};

export const shortcutGroups = (bindings: Bindings, macDesktop = false): readonly ShortcutGroup[] => [
  {
    id: "place",
    title: "Place tabs",
    description: "Tabs across the top of the window. Hold the modifier to number them.",
    modifierGroup: "place",
    shortcuts: [
      { id: "place-go", label: "Go to place tab 1–9", keys: [...bindings.place, "1–9"] },
      { id: "close-place", label: "Close top tab", keys: [...bindings.place, "W"] },
    ],
  },
  {
    id: "session",
    title: "Session tabs",
    description: "Tabs in the sidebar. Hold the modifier to number them.",
    modifierGroup: "session",
    shortcuts: [
      { id: "session-go", label: "Go to left tab 1–9", keys: [...bindings.session, "1–9"] },
      { id: "close-session", label: "Close left tab", keys: [...bindings.session, "W"] },
    ],
  },
  {
    id: "computer",
    title: "Computers",
    description: "Computers in the sidebar, in order.",
    modifierGroup: "computer",
    shortcuts: [{ id: "computer-go", label: "Jump to computer 1–9", keys: [...bindings.computer, "1–9"] }],
  },
  {
    id: "quick",
    title: "Quick select",
    description: "Then press 1–9 to pick one. Escape cancels.",
    modifierGroup: null,
    shortcuts: [
      { id: "quick-computer", label: "Pick a computer", keys: ["⌥", "C"] },
      { id: "quick-project", label: "Pick a project", keys: ["⌥", "P"] },
      { id: "quick-space", label: "Pick a Space", keys: ["⌥", "S"] },
    ],
  },
  {
    id: "navigation",
    title: "Navigation",
    description: "Move between places.",
    modifierGroup: null,
    shortcuts: [
      { id: "overview", label: "Current overview", keys: ["⌘", "0"] },
      { id: "all-computers", label: "All computers", keys: ["⌥", "0"] },
      { id: "next-place", label: "Next place tab", keys: ["⌃", "Tab"] },
      { id: "previous-place", label: "Previous place tab", keys: ["⌃", "⇧", "Tab"] },
      { id: "back-forward", label: "Back / Forward", keys: ["⌘", "[ ]"] },
      { id: "back", label: "Back", keys: ["⌘", "⌥", "←"] },
      { id: "forward", label: "Forward", keys: ["⌘", "⌥", "→"] },
      { id: "go-to", label: "Search Studio", keys: ["⌘", "K"] },
      { id: "chat-new", label: "New chat", keys: ["⌘", "N"] },
    ],
  },
  {
    id: "terminals",
    title: "Terminals",
    description: "Panes in the open terminal tab.",
    modifierGroup: null,
    shortcuts: [
      { id: "terminal-confirm", label: "Confirm end terminal", keys: ["⌘", "↵"], scope: "confirm" },
      { id: "terminal-cancel", label: "Cancel end terminal", keys: ["Esc"], scope: "confirm" },
      { id: "terminal-resume", label: "Restart agent in ended pane", keys: ["⌘", "⇧", "R"], scope: "terminal" },
      { id: "terminal-restart", label: "New shell in ended pane", keys: ["⌘", "⇧", "N"], scope: "terminal" },
      { id: "terminal-edit", label: "Open scrollback in $EDITOR", keys: ["⌘", "⇧", "E"], scope: "terminal" },
      { id: "terminal-popup", label: "Show or hide popup shell", keys: ["⌘", "⇧", "P"], scope: "terminal" },
      { id: "terminal-find", label: "Find in terminal", keys: ["⌘", "F"], scope: "terminal" },
      { id: "terminal-copy", label: "Keyboard copy mode", keys: ["⌘", "⇧", "Y"], scope: "terminal" },
      { id: "terminal-select-copy", label: "Toggle copy on select", keys: ["⌘", "⇧", "C"], scope: "terminal" },
      {
        id: "terminal-osc",
        label: "Allow or block clipboard writes from this computer (OSC 52)",
        keys: ["⌘", "⌥", "⇧", "C"],
        scope: "terminal",
      },
      { id: "terminal-link", label: "Open URL or file in editor", keys: ["⌘", "Click"], scope: "terminal" },
      { id: "terminal-paste", label: "Paste text or image", keys: ["⌘", "V"], scope: "terminal" },
      { id: "terminal-new", label: "New terminal", keys: ["⌘", "T"] },
      { id: "terminal-split-right", label: "Split right", keys: ["⌘", "D"], scope: "terminal" },
      { id: "terminal-split-down", label: "Split down", keys: ["⌘", "⇧", "D"], scope: "terminal" },
      {
        id: "terminal-focus",
        label: "Previous / next pane",
        keys: ["⌘", "[ ]"],
        scope: "terminal",
        shadows: "back-forward",
      },
      { id: "terminal-zoom", label: "Zoom pane", keys: ["⌘", "⇧", "↵"], scope: "terminal" },
      {
        id: "terminal-close-pane",
        label: "Close pane, asks if something runs (last pane closes the tab)",
        keys: ["⌘", "W"],
        scope: "terminal",
        ...shadowing(bindings, "⌘"),
      },
      { id: "terminal-balance", label: "Equalize panes", keys: ["⌘", "⇧", "="], scope: "terminal" },
      { id: "terminal-move", label: "Move pane to a new tab", keys: ["⌘", "⇧", "T"], scope: "terminal" },
      { id: "terminal-swap", label: "Swap with adjacent pane", keys: ["⌘", "⇧", "← → ↑ ↓"], scope: "terminal" },
      { id: "terminal-adjacent", label: "Focus adjacent pane", keys: ["⌘", "⌥", "⇧", "← → ↑ ↓"], scope: "terminal" },
      { id: "terminal-resize", label: "Resize the focused split", keys: ["⌘", "⌃", "← → ↑ ↓"], scope: "terminal" },
    ],
  },
  {
    id: "copy",
    title: "Terminal copy and find",
    description: "While selecting terminal history.",
    modifierGroup: null,
    shortcuts: [
      { id: "copy-move", label: "Move by cell", keys: ["h j k l"], scope: "copy" },
      { id: "copy-word", label: "Move by word", keys: ["w b e"], scope: "copy" },
      { id: "copy-bigword", label: "Move by space-separated word", keys: ["⇧", "W B E"], scope: "copy" },
      { id: "copy-para", label: "Move by paragraph", keys: ["{ }"], scope: "copy" },
      { id: "copy-last", label: "Last line", keys: ["⇧", "G"], scope: "copy" },
      { id: "copy-reverse", label: "Reverse search direction", keys: ["⇧", "N"], scope: "copy" },
      { id: "copy-row", label: "Select whole lines", keys: ["⇧", "V"], scope: "copy" },
      { id: "copy-page", label: "Full or half page", keys: ["⌃", "B F U D"], scope: "copy" },
      { id: "copy-line", label: "Start or end of line", keys: ["0 $"], scope: "copy" },
      { id: "copy-end", label: "First line", keys: ["g"], scope: "copy" },
      { id: "copy-select", label: "Select text", keys: ["v Space"], scope: "copy" },
      { id: "copy-find", label: "Search both ways", keys: ["/ ?"], scope: "copy", shadows: "shortcuts" },
      { id: "copy-repeat", label: "Repeat search", keys: ["n"], scope: "copy" },
      { id: "copy-yank", label: "Copy selection", keys: ["y ↵"], scope: "copy" },
      { id: "copy-exit", label: "Leave copy mode", keys: ["q Esc"], scope: "copy" },
      { id: "find-next", label: "Previous match", keys: ["↵"], scope: "find" },
      { id: "find-prev", label: "Next match", keys: ["⇧", "↵"], scope: "find" },
      { id: "find-exit", label: "Leave find", keys: ["Esc"], scope: "find" },
    ],
  },
  {
    id: "new-session-menu",
    title: "New session menu",
    description: "While the New session menu is open.",
    modifierGroup: null,
    shortcuts: [
      {
        id: "new-menu-terminal",
        label: "New terminal",
        keys: ["⌘", "T"],
        scope: "new-session-menu",
        shadows: "terminal-new",
      },
      { id: "new-menu-agent", label: "Start an installed agent", keys: ["1–9"], scope: "new-session-menu" },
      { id: "new-menu-space", label: "New space", keys: ["⌘", "N"], scope: "new-session-menu", shadows: "chat-new" },
    ],
  },
  {
    id: "session-tree",
    title: "Session tree",
    description: "On a focused session in the sidebar.",
    modifierGroup: null,
    shortcuts: [
      {
        id: "session-remove",
        label: "End, archive or remove the focused row",
        keys: ["Delete"],
        scope: "session-tree",
      },
      { id: "session-rename", label: "Rename terminal", keys: ["F2"], scope: "session-tree" },
      { id: "session-pin", label: "Pin or unpin tab", keys: ["P"], scope: "session-tree" },
      { id: "session-move", label: "Move tab", keys: ["⇧", "↑ ↓"], scope: "session-tree" },
      { id: "session-collapse", label: "Collapse children", keys: ["←"], scope: "session-tree" },
      { id: "session-expand", label: "Expand children", keys: ["→"], scope: "session-tree" },
    ],
  },
  {
    id: "chats",
    title: "Chats",
    description: "The open chat and its side panel.",
    modifierGroup: null,
    shortcuts: [
      { id: "chat-approval", label: "Jump to the waiting approval", keys: ["⌘", "J"], scope: "chat" },
      { id: "chat-panel", label: "Toggle side panel", keys: ["⌘", "⌥", "B"], scope: "chat" },
      { id: "chat-panel-maximize", label: "Maximize or restore side panel", keys: ["⌘", "⌥", "E"], scope: "chat" },
    ],
  },
  {
    id: "folder-picker",
    title: "Folder picker",
    description: "When choosing a project or Space folder.",
    modifierGroup: null,
    shortcuts: [
      { id: "folder-row", label: "Move between folders", keys: ["↑ ↓"], scope: "folder-picker" },
      { id: "folder-column", label: "Move between columns", keys: ["← →"], scope: "folder-picker" },
      { id: "folder-up", label: "Enclosing folder", keys: ["⌘", "↑"], scope: "folder-picker" },
      { id: "folder-new", label: "New folder", keys: ["⌘", "⇧", "N"], scope: "folder-picker" },
      { id: "folder-hidden", label: "Show or hide hidden folders", keys: ["⌘", "⇧", "."], scope: "folder-picker" },
      { id: "folder-choose", label: "Choose folder or confirm name", keys: ["↵"], scope: "folder-picker" },
      { id: "folder-close", label: "Cancel", keys: ["Esc"], scope: "folder-picker" },
    ],
  },
  {
    id: "new-project",
    title: "New project form",
    description: "When creating a project or Space.",
    modifierGroup: null,
    shortcuts: [
      { id: "project-submit", label: "Create or open", keys: ["⌘", "↵"], scope: "new-project" },
      { id: "project-cancel", label: "Cancel", keys: ["Esc"], scope: "new-project" },
    ],
  },
  {
    id: "files",
    title: "Files",
    description: "In a Files folder, on the selected item.",
    modifierGroup: null,
    shortcuts: [
      { id: "files-open", label: "Open beside", keys: ["⌘", "↓"], scope: "files" },
      { id: "files-open-tab", label: "Open in its own tab", keys: ["⌥", "⌘", "↓"], scope: "files" },
      { id: "files-open-system", label: "Open in default app", keys: ["⇧", "⌘", "O"], scope: "files" },
      { id: "files-up", label: "Enclosing folder", keys: ["⌘", "↑"], scope: "files" },
      { id: "files-quick-look", label: "Quick Look", keys: ["Space"], scope: "files" },
      { id: "files-rename", label: "Rename", keys: ["↵"], scope: "files" },
      { id: "files-new-file", label: "New file", keys: ["⌘", "N"], scope: "files", shadows: "chat-new" },
      { id: "files-new-folder", label: "New folder", keys: ["⇧", "⌘", "N"], scope: "files" },
      { id: "files-add", label: "Add files", keys: ["⌘", "U"], scope: "files" },
      { id: "files-duplicate", label: "Duplicate", keys: ["⌘", "D"], scope: "files" },
      { id: "files-copy", label: "Copy", keys: ["⌘", "C"], scope: "files" },
      { id: "files-paste", label: "Paste / move here", keys: ["⌘", "V"], scope: "files" },
      { id: "files-move", label: "Move here", keys: ["⌥", "⌘", "V"], scope: "files" },
      { id: "files-paste-into", label: "Paste into selected folder", keys: ["⇧", "⌘", "V"], scope: "files" },
      { id: "files-copy-path", label: "Copy path", keys: ["⌥", "⌘", "C"], scope: "files" },
      { id: "files-reveal", label: "Show in Finder or file manager", keys: ["⌥", "⌘", "R"], scope: "files" },
      { id: "files-save-copy", label: "Save a copy", keys: ["⇧", "⌘", "S"], scope: "files" },
      { id: "files-trash", label: "Move to Trash (asks first)", keys: ["⌘", "⌫"], scope: "files" },
      { id: "files-search", label: "Search this folder", keys: ["⌘", "F"], scope: "files" },
      { id: "files-hidden", label: "Show or hide hidden files", keys: ["⇧", "⌘", "."], scope: "files" },
      { id: "files-preview", label: "Show or hide preview", keys: ["⇧", "⌘", "P"], scope: "files" },
      {
        id: "files-sort",
        label: "Sort by name / kind / date modified / size",
        keys: ["⌃", "⌥", "⌘", "1 2 3 4"],
        scope: "files",
      },
      { id: "files-order", label: "Ascending / descending", keys: ["⌃", "⌥", "⌘", "↑ ↓"], scope: "files" },
      { id: "files-group", label: "Group by none / kind / date", keys: ["⌃", "⌥", "⌘", "0 5 6"], scope: "files" },
    ],
  },
  {
    id: "apps",
    title: "Apps",
    description: "In Apps or an installed app tab.",
    modifierGroup: null,
    shortcuts: [
      { id: "apps-search", label: "Search apps", keys: ["⌘", "K"], scope: "apps", shadows: "go-to" },
      { id: "apps-new", label: "New app", keys: ["⌘", "N"], scope: "apps", shadows: "chat-new" },
    ],
  },
  {
    id: "window",
    title: "Window",
    description: "The whole window.",
    modifierGroup: null,
    shortcuts: [
      { id: "sidebar", label: "Toggle sidebar", keys: ["⌘", "B"] },
      { id: "settings", label: "Settings", keys: ["⌘", ","] },
      { id: "reload", label: "Reload the window (terminals keep running)", keys: ["⌘", "R"] },
      { id: "shortcuts", label: "Show shortcuts", keys: ["?"] },
      ...(macDesktop
        ? [
            { id: "quit", label: "Quit (hold, or press twice)", keys: ["⌘", "Q"] },
            { id: "quit-end", label: "Quit and end terminals", keys: ["⌥", "⌘", "Q"] },
          ]
        : []),
    ],
  },
];

const normalize = (text: string) => text.trim().toLowerCase();

export const filterShortcuts = (groups: readonly ShortcutGroup[], query: string): readonly ShortcutGroup[] => {
  const needle = normalize(query);
  if (!needle) return groups;
  return groups
    .map((group) =>
      normalize(group.title).includes(needle)
        ? group
        : { ...group, shortcuts: group.shortcuts.filter((shortcut) => normalize(shortcut.label).includes(needle)) },
    )
    .filter((group) => group.shortcuts.length > 0);
};
