import type { StudioStatusKind } from "../icon-map.js";

export const PILL_TONES = ["neutral", "working", "needs-you", "done", "failed", "info", "brand"] as const;
export type PillTone = (typeof PILL_TONES)[number];

export const AGENT_MARKS = ["claude", "codex", "opencode", "pi", "hermes", "matrix", "shell", "antigravity"] as const;
export type AgentMarkKind = (typeof AGENT_MARKS)[number];
export const AGENT_MARK_LETTERS: Record<AgentMarkKind, string> = { claude: "C", codex: "X", opencode: "O", pi: "π", hermes: "H", matrix: "M", shell: "$", antigravity: "A" };
export const AGENT_MARK_NAMES: Record<AgentMarkKind, string> = { claude: "Claude", codex: "Codex", opencode: "OpenCode", pi: "Pi", hermes: "Hermes", matrix: "Matrix", shell: "Shell", antigravity: "Antigravity" };

export function isAgentMarkKind(value: string): value is AgentMarkKind {
  return (AGENT_MARKS as readonly string[]).includes(value);
}

const STATUS_LABELS: Record<StudioStatusKind, string> = {
  working: "Working",
  "needs-you": "Needs you",
  done: "Done",
  failed: "Failed",
  idle: "Idle",
  offline: "Offline",
  none: "No status",
};

export function statusLabel(status: StudioStatusKind): string {
  return STATUS_LABELS[status];
}

export type MachineConnection = "connected" | "reconnecting" | "offline" | "signed-out" | "unavailable";

const CONNECTION_LABEL: Record<MachineConnection, string> = {
  connected: "connected",
  reconnecting: "reconnecting",
  offline: "offline",
  "signed-out": "not signed in",
  unavailable: "unavailable",
};

export function machineConnectionLabel(connection: MachineConnection): string {
  return CONNECTION_LABEL[connection];
}

// Electron accelerator names (Cmd, CmdOrCtrl, Command, Opt) read the same as the Mod form.
const MAC_SYMBOLS: Record<string, string> = {
  Meta: "⌘", Mod: "⌘", Cmd: "⌘", Command: "⌘", CmdOrCtrl: "⌘", CommandOrControl: "⌘",
  Ctrl: "⌃", Control: "⌃", Alt: "⌥", Option: "⌥", Opt: "⌥", Shift: "⇧", Enter: "↵", Escape: "Esc", Backspace: "⌫",
};
const OTHER_SYMBOLS: Record<string, string> = {
  Meta: "Ctrl", Mod: "Ctrl", Cmd: "Ctrl", Command: "Ctrl", CmdOrCtrl: "Ctrl", CommandOrControl: "Ctrl",
  Ctrl: "Ctrl", Control: "Ctrl", Alt: "Alt", Option: "Alt", Opt: "Alt", Shift: "Shift", Enter: "Enter", Escape: "Esc", Backspace: "Backspace",
};

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return true;
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? "";
  return /mac|iphone|ipad/i.test(platform);
}

/** "Mod+Shift+T" → "⌘⇧T" on macOS, "Ctrl+Shift+T" elsewhere. */
export function formatShortcut(shortcut: string, mac = isMacPlatform()): string {
  const parts = shortcut.split("+").filter(Boolean);
  const mapped = parts.map((part) => (mac ? MAC_SYMBOLS : OTHER_SYMBOLS)[part] ?? (part.length === 1 ? part.toUpperCase() : part));
  return mac ? mapped.join("") : mapped.join("+");
}
