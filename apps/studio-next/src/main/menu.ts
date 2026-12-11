import type { MenuItemConstructorOptions } from "electron";

/**
 * The native menu (macOS menu bar; the same accelerators drive Windows/Linux).
 *
 * The renderer owns every shortcut (features register `keys` on commands), so
 * these items only show the key and run the command when clicked:
 * - a key press reaches the page first; the page handles it and prevents the
 *   default, so the menu never fires too. A press the page did not handle
 *   reaches the menu as `triggeredByAccelerator` and is ignored here, so
 *   nothing runs twice and no key loops back.
 * - a click sends `{ id, keys }` to the page (STUDIO_COMMAND_CHANNEL); the
 *   preload hands it to `studioHost.onCommand` listeners, or replays the key
 *   when no listener is wired yet.
 * Off macOS the accelerators are displayed but not registered.
 *
 * Mirrors the renderer's keys (shell/commands.ts, features/terminals/keymap.ts,
 * chat, files, settings). Change both together.
 */
export interface MenuCommand { id: string; label: string; keys?: string }

export function menuCommands(isMac: boolean): Record<string, MenuCommand[]> {
  const pane = (mac: string, other: string) => (isMac ? mac : other);
  return {
    file: [
      { id: "chat.new", label: "New Chat", keys: "mod+n" },
      { id: "terminal.new", label: "New Terminal", keys: "mod+t" },
      { id: "browser.new", label: "New Browser Tab", keys: "mod+shift+b" },
      { id: "files.open", label: "Open Files", keys: "mod+shift+e" },
      { id: "studio.export-spaces", label: "Export Studio Spaces…" },
    ],
    close: [
      { id: "tab.reopen", label: "Reopen Closed Tab", keys: "mod+shift+t" },
      { id: "tab.close", label: "Close Tab", keys: "mod+w" },
    ],
    find: [
      { id: "terminal.find", label: "Find in Terminal", keys: pane("mod+f", "ctrl+shift+f") },
      { id: "terminal.find-any", label: "Find a Terminal…", keys: "mod+p" },
    ],
    view: [
      { id: "palette.open", label: "Command Palette…", keys: "mod+k" },
      { id: "shortcuts.open-alt", label: "Keyboard Shortcuts", keys: "mod+/" },
      { id: "sidebar.toggle", label: "Toggle Sidebar", keys: "mod+b" },
      { id: "panel.toggle", label: "Toggle Right Panel", keys: "mod+j" },
      { id: "chat.history", label: "Chat History", keys: "mod+shift+h" },
      { id: "source-control.changes", label: "Source Control Changes", keys: "mod+shift+g" },
    ],
    go: [
      { id: "attention.next", label: "Next Needs You", keys: "mod+shift+a" },
      { id: "computers.switch", label: "Switch Computer…", keys: "mod+shift+c" },
      { id: "computers.reconnect", label: "Reconnect", keys: "mod+shift+r" },
    ],
    appearance: [
      { id: "theme.toggle", label: "Switch Light / Dark" },
      { id: "theme.system", label: "Follow System Appearance" },
    ],
    terminal: [
      { id: "terminal.split-right", label: "Split Right", keys: pane("mod+d", "ctrl+shift+d") },
      { id: "terminal.split-down", label: "Split Down", keys: pane("mod+shift+d", "ctrl+shift+e") },
      { id: "terminal.zoom", label: "Zoom Pane", keys: pane("mod+shift+enter", "ctrl+shift+enter") },
      { id: "terminal.next-pane", label: "Next Pane", keys: "mod+]" },
      { id: "terminal.previous-pane", label: "Previous Pane", keys: "mod+[" },
      { id: "terminal.hide-pane", label: "Hide Pane (Keeps Running)", keys: "mod+shift+w" },
      { id: "terminal.rename", label: "Rename Terminal…", keys: "f2" },
    ],
    tabs: [
      { id: "tab.next", label: "Next Tab", keys: "ctrl+tab" },
      { id: "tab.previous", label: "Previous Tab", keys: "ctrl+shift+tab" },
      ...Array.from({ length: 9 }, (_, index) => ({ id: `tab.go-${index + 1}`, label: `Tab ${index + 1}`, keys: `mod+${index + 1}` })),
    ],
    settings: [{ id: "settings.open", label: "Settings…", keys: "mod+," }],
  };
}

const KEY_NAMES: Record<string, string> = {
  enter: "Enter", tab: "Tab", arrowleft: "Left", arrowright: "Right", arrowup: "Up", arrowdown: "Down", escape: "Escape", ",": ",", "]": "]", "[": "[", "/": "/",
};

/** "mod+shift+d" -> "CmdOrCtrl+Shift+D" (Electron accelerator syntax). */
export function toAccelerator(keys: string): string {
  const parts = keys.toLowerCase().split("+");
  let key = parts.pop() ?? "";
  if (key === "") { parts.pop(); key = "Plus"; }
  const named = KEY_NAMES[key] ?? (/^f\d{1,2}$/.test(key) ? key.toUpperCase() : key.length === 1 ? key.toUpperCase() : key);
  const modifiers = [
    parts.includes("mod") ? "CmdOrCtrl" : "",
    parts.includes("ctrl") ? "Ctrl" : "",
    parts.includes("alt") ? "Alt" : "",
    parts.includes("shift") ? "Shift" : "",
  ].filter(Boolean);
  return [...modifiers, named].join("+");
}

export interface MenuActions {
  appName: string;
  isMac: boolean;
  isPackaged: boolean;
  /** A menu item was clicked (never a key press): run this renderer command. */
  command(command: MenuCommand): void;
  newWindow(): void;
  closeWindow(): void;
  reload(): void;
  toggleDevTools(): void;
  zoom(action: "in" | "out" | "reset"): void;
  openExternal(url: string): void;
}

export function buildMenuTemplate(actions: MenuActions): MenuItemConstructorOptions[] {
  const commands = menuCommands(actions.isMac);
  const item = (command: MenuCommand): MenuItemConstructorOptions => ({
    label: command.label,
    ...(command.keys ? { accelerator: toAccelerator(command.keys), registerAccelerator: actions.isMac } : {}),
    click: (_item, _window, event) => {
      // A key the page did not handle: running it here would loop or run twice.
      if (event.triggeredByAccelerator) return;
      actions.command(command);
    },
  });
  const items = (list: MenuCommand[] | undefined) => (list ?? []).map(item);
  const separator: MenuItemConstructorOptions = { type: "separator" };

  return [
    ...(actions.isMac ? [{
      label: actions.appName,
      submenu: [
        { role: "about" as const },
        separator,
        ...items(commands.settings),
        separator,
        { role: "services" as const },
        separator,
        { role: "hide" as const },
        { role: "hideOthers" as const },
        { role: "unhide" as const },
        separator,
        { role: "quit" as const },
      ],
    }] : []),
    {
      label: "File",
      submenu: [
        ...items(commands.file),
        separator,
        { label: "New Window", click: () => actions.newWindow() },
        separator,
        ...items(commands.close),
        { label: "Close Window", click: () => actions.closeWindow() },
        ...(actions.isMac ? [] : [separator, ...items(commands.settings), separator, { role: "quit" as const }]),
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" }, { role: "redo" }, separator,
        { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "pasteAndMatchStyle" }, { role: "delete" }, { role: "selectAll" },
        separator,
        ...items(commands.find),
      ],
    },
    {
      label: "View",
      submenu: [
        ...items(commands.view),
        separator,
        ...items(commands.go),
        separator,
        ...items(commands.appearance),
        separator,
        { label: "Actual Size", accelerator: "CmdOrCtrl+0", click: () => actions.zoom("reset") },
        { label: "Zoom In", accelerator: "CmdOrCtrl+=", click: () => actions.zoom("in") },
        { label: "Zoom Out", accelerator: "CmdOrCtrl+-", click: () => actions.zoom("out") },
        separator,
        { role: "togglefullscreen" },
        ...(actions.isPackaged ? [] : [
          separator,
          { label: "Reload", accelerator: "CmdOrCtrl+Alt+R", click: () => actions.reload() },
          { label: "Developer Tools", accelerator: actions.isMac ? "Alt+Cmd+I" : "Ctrl+Shift+I", click: () => actions.toggleDevTools() },
        ]),
      ],
    },
    { label: "Terminal", submenu: items(commands.terminal) },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        ...(actions.isMac ? [{ role: "zoom" as const }] : []),
        separator,
        ...items(commands.tabs?.slice(0, 2)),
        { label: "Go to Tab", submenu: items(commands.tabs?.slice(2)) },
        ...(actions.isMac ? [separator, { role: "front" as const }] : []),
      ],
    },
    {
      role: "help",
      submenu: [{ label: "Matrix OS Help", click: () => actions.openExternal("https://matrix-os.com/docs") }],
    },
  ];
}
