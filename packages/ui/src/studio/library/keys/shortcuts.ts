import { appSwitchPosition } from "@matrix-os/contracts/keyboard-shortcuts";
import { defaults, directoryLetters, type Bindings } from "./preferences.js";

export type KeyInput = Partial<Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing">>;
export type SessionKind = -1 | 0 | 1 | 2;
export type DirectorySection = 0 | 1 | 2;
export type QuickSelection = "session" | "directory";
export type ViewTarget = { kind: SessionKind } | { section: DirectorySection };
export type NumberTarget = { type: "place" | "tab" | "machine" | "space"; i: number };
export type HintMode = "place" | "session" | "";
export type LibraryAction = NumberTarget
  | { type: "view"; target: ViewTarget }
  | { type: "close"; row: "top" | "left" }
  | { type: "history"; delta: -1 | 1 }
  | { type: "overview" | "chat" | "terminal" | "toggle" | "find" | "settings" | "keys" | "escape" };
export type KeyEnvironment = {
  browser?: boolean;
  mac?: boolean;
  detached?: boolean;
  typing?: boolean;
  prompt?: boolean;
};

const sessionKinds: readonly SessionKind[] = [-1, 0, 1, 2];
const directorySections: readonly DirectorySection[] = [0, 1, 2];

export function modifier(event: KeyInput): string {
  return [event.metaKey && "Meta", event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift"]
    .filter(Boolean).join("+");
}

export function viewShortcut(event: KeyInput, typing = false, bindings: Bindings = defaults): ViewTarget | undefined {
  if (event.isComposing) return;
  const mod = modifier(event);
  if (mod === "Meta+Alt") {
    const kind = sessionKinds[Number(event.code?.match(/^Digit([1-4])$/)?.[1]) - 1];
    if (kind !== undefined) return { kind };
  }
  if (mod === "Meta+Shift" || (!typing && mod === bindings.directory)) {
    const section = directorySections[directoryLetters.findIndex((key) => event.code === "Key" + key)];
    if (section !== undefined) return { section };
  }
}

export function numbered<T>(groups: ReadonlyArray<readonly T[]>): T[] {
  return groups.flat().slice(0, 9);
}

export function choiceDigit(event: KeyInput, active: boolean, typing: boolean): number | undefined {
  if (!active || typing || event.isComposing || modifier(event)) return;
  const digit = event.code?.match(/^Digit([1-9])$/)?.[1];
  if (digit) return Number(digit);
}

export function tabShortcut(event: KeyInput, typing = false, bindings: Bindings = defaults, detached = false): NumberTarget | undefined {
  if (event.isComposing) return;
  const digit = event.code?.match(/^Digit([1-9])$/)?.[1];
  if (!digit) return;
  const mod = modifier(event);
  const i = Number(digit) - 1;
  if (detached && mod === "Meta") return { type: "tab", i };
  if (typing && mod === "Alt") return;
  if (mod === bindings.left) return { type: "tab", i };
  if (mod === bindings.top) return { type: "place", i };
  if (mod === bindings.computer) return { type: "machine", i };
  if (mod === bindings.space) return { type: "space", i };
}

export function closeTarget(event: KeyInput, bindings: Bindings = defaults, detached = false): "top" | "left" | undefined {
  if (event.code !== "KeyW" || event.isComposing) return;
  const mod = modifier(event);
  if (detached && mod === "Meta") return "top";
  if (mod === bindings.top) return "top";
  if (mod === bindings.left) return "left";
}

export function hintMode(event: KeyInput, typing = false, bindings: Bindings = defaults, detached = false): HintMode {
  const mod = modifier(event);
  if (event.isComposing || (typing && mod === "Alt")) return "";
  if (detached) return mod === "Meta" ? "place" : "";
  return mod === bindings.top ? "place" : mod === bindings.left ? "session" : "";
}

export function editing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && !target.matches(".xterm-helper-textarea")
    && (target.isContentEditable || target.matches("input,textarea,select"));
}

/** Off macOS the browser uses Ctrl for its Command-equivalent, leaving Super for the Library Control group. */
export function libraryKeyInput(event: KeyInput, { browser, mac }: KeyEnvironment): KeyInput {
  if (!browser || mac !== false || Boolean(event.metaKey) === Boolean(event.ctrlKey)) return event;
  return { code: event.code, key: event.key, metaKey: event.ctrlKey, ctrlKey: event.metaKey,
    altKey: event.altKey, shiftKey: event.shiftKey, isComposing: event.isComposing };
}

const commandKeys = {
  KeyN: { type: "chat" },
  KeyT: { type: "terminal" },
  KeyB: { type: "toggle" },
  KeyK: { type: "find" },
  Comma: { type: "settings" },
} as const satisfies Record<string, LibraryAction>;

export function libraryAction(input: KeyInput, bindings: Bindings, environment: KeyEnvironment = {}): LibraryAction | undefined {
  const { browser, detached, typing, prompt } = environment;
  const event = libraryKeyInput(input, environment);
  if (event.isComposing) return;
  const mod = modifier(event);
  const code = event.code ?? "";
  if (browser && mod === "Meta" && /^(Key[WNT]|Digit[1-9])$/.test(code)) return;
  if (browser && mod === "Alt+Shift" && (code === "KeyN" || code === "KeyT")) return commandKeys[code];

  const row = closeTarget(event, bindings, detached);
  if (row) return { type: "close", row };
  if (mod === "Meta" && Object.hasOwn(commandKeys, code)) return commandKeys[code as keyof typeof commandKeys];

  const target = viewShortcut(event, typing, bindings);
  if (target) return { type: "view", target };
  const direct = tabShortcut(event, typing && !prompt, bindings, detached);
  if (direct) return direct;
  if (code === "Digit0" && mod === "Meta") return { type: "overview" };
  if (code === "Digit0" && mod === "Ctrl") return { type: "space", i: -1 };
  if (code === "Digit0" && mod === "Alt" && !typing) return { type: "machine", i: -1 };
  if (!typing && mod === "Meta" && (code === "BracketLeft" || code === "BracketRight")) {
    return { type: "history", delta: code === "BracketLeft" ? -1 : 1 };
  }
  if (!typing && event.key === "?" && (mod === "" || mod === "Shift")) return { type: "keys" };
  if (event.key === "Escape" && !mod) return { type: "escape" };
  if (mod === "Ctrl" && code === "KeyK") return { type: "find" };
}

/** The native menu emits the action id. Replay its Library default chord through the active window's bindings. */
export function nativeLibraryAction(id: string, bindings: Bindings, detached = false): LibraryAction | undefined {
  const position = appSwitchPosition(id);
  if (position !== undefined) return libraryAction({ metaKey: true, code: "Digit" + position }, bindings, { detached });
  if (id === "tabs.close") return libraryAction({ metaKey: true, code: "KeyW" }, bindings, { detached });
  if (id === "tabs.new") return commandKeys.KeyT;
  if (id === "tabs.new-context") return commandKeys.KeyN;
  if (id === "nav.palette") return commandKeys.KeyK;
  if (id === "nav.settings") return commandKeys.Comma;
}
