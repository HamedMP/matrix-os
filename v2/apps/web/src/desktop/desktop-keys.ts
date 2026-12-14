import { DesktopIconSize, DesktopSortKey } from "@mos/contracts";
import { currentHost } from "@mos/client/host";

const host = currentHost();
const mac = host.kind === "desktop" ? host.platform === "darwin" : /Mac|iPad|iPhone/.test(navigator.platform);

type Key = {
  readonly code: string;
  readonly display: string;
  readonly mod?: boolean;
  readonly alt?: boolean;
  readonly shift?: boolean;
};

const modKey = (code: string, label: string, alt = false, shift = false): Key => ({
  code,
  mod: true,
  alt,
  shift,
  display: mac
    ? `${alt ? "⌥" : ""}${shift ? "⇧" : ""}⌘${label}`
    : `Ctrl+${alt ? "Alt+" : ""}${shift ? "Shift+" : ""}${label}`,
});

const numbered = (digit: number, shift = false) => modKey(`Digit${digit}`, String(digit), true, shift);

export const desktopKeys = {
  newFolder: modKey("KeyN", "N", true),
  newApp: modKey("KeyA", "A", true),
  tidy: modKey("KeyT", "T", true),
  wallpaper: modKey("KeyP", "P", true),
  showIcons: modKey("KeyH", "H", true),
  showDesktop: modKey("KeyD", "D", true),
  files: modKey("KeyO", "O", true),
  paste: modKey("KeyV", "V"),
  cut: modKey("KeyX", "X"),
  settings: modKey("Comma", ",", true),
  undo: modKey("KeyZ", "Z"),
  open: { code: "Enter", display: "↵" },
  rename: { code: "F2", display: "F2" },
  info: modKey("KeyI", "I"),
  trash: modKey("Backspace", "⌫"),
  confirm: modKey("Enter", "↵"),
  dismiss: { code: "Escape", display: "Esc" },
  selectAll: modKey("KeyA", "A"),
} satisfies Record<string, Key>;

export const sortKeys = DesktopSortKey.options.map((id, index) => ({
  id,
  label: ["Name", "Kind", "Date added", "Date opened"][index] ?? id,
  key: numbered(index + 1),
}));

export const sizeKeys = DesktopIconSize.options.map((id, index) => ({
  id,
  label: id[0]?.toUpperCase() + id.slice(1),
  key: numbered(index + 1, true),
}));

export const matchesDesktopKey = (
  event: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  key: Key,
) =>
  event.code === key.code &&
  (mac ? event.metaKey : event.ctrlKey) === Boolean(key.mod) &&
  !(mac ? event.ctrlKey : event.metaKey) &&
  event.altKey === Boolean(key.alt) &&
  event.shiftKey === Boolean(key.shift);
