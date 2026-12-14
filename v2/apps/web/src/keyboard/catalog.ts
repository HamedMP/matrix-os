import type { BindingGroup, Bindings } from "./modifiers";

export type ShortcutScope = "everywhere" | "terminal";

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

export const shortcutGroups = (bindings: Bindings, macDesktop = false): readonly ShortcutGroup[] => [
  {
    id: "place",
    title: "Place tabs",
    description: "Tabs across the top of the window.",
    modifierGroup: "place",
    shortcuts: [{ id: "place-go", label: "Go to place tab 1–9", keys: [...bindings.place, "1–9"] }],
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
      { id: "close-place", label: "Close place tab", keys: ["⌘", "W"] },
      { id: "next-place", label: "Next place tab", keys: ["⌃", "Tab"] },
      { id: "previous-place", label: "Previous place tab", keys: ["⌃", "⇧", "Tab"] },
      { id: "back", label: "Back", keys: ["⌘", "⌥", "←"] },
      { id: "forward", label: "Forward", keys: ["⌘", "⌥", "→"] },
      { id: "go-to", label: "Go to or search", keys: ["⌘", "K"] },
    ],
  },
  {
    id: "terminals",
    title: "Terminals",
    description: "Panes in the open terminal tab.",
    modifierGroup: null,
    shortcuts: [
      { id: "terminal-new", label: "New terminal", keys: ["⌘", "T"] },
      { id: "terminal-split-right", label: "Split right", keys: ["⌘", "D"], scope: "terminal" },
      { id: "terminal-split-down", label: "Split down", keys: ["⌘", "⇧", "D"], scope: "terminal" },
      { id: "terminal-focus", label: "Previous / next pane", keys: ["⌘", "[ ]"], scope: "terminal" },
      { id: "terminal-zoom", label: "Zoom pane", keys: ["⌘", "⇧", "↵"], scope: "terminal" },
      {
        id: "terminal-close-pane",
        label: "Close pane, keeps running (last pane closes the tab)",
        keys: ["⌘", "W"],
        scope: "terminal",
        shadows: "close-place",
      },
      { id: "terminal-end", label: "End terminal (asks first)", keys: ["⌘", "⌥", "W"], scope: "terminal" },
      { id: "terminal-reopen", label: "Reopen last closed terminal", keys: ["⌘", "⇧", "T"] },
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
