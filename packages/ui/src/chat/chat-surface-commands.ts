import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { CHAT_MODEL_PICKER_SHORTCUT } from "@matrix-os/contracts/keyboard-shortcuts";
import { studioCommands } from "../studio/registry/registries.js";
import { MAX_REGISTRY_LISTENERS } from "../studio/registry/create-registry.js";
import { matchesShortcut, platformShortcut } from "../studio/model/shortcuts.js";
import { isMacPlatform } from "../studio/primitives/primitive-model.js";

/**
 * Figma 3b.12's Chat keys as Studio commands, so the shortcut sheet, Settings → Shortcuts and the palette list them.
 * The focused Chat composer binds every one of them itself (`keyBinding: "surface"`): the shell's chord dispatch never
 * runs them, so a terminal or any other surface keeps these keys.
 */

export { CHAT_MODEL_PICKER_SHORTCUT };

/** What the focused Chat surface can do; the host passes only what its composer has. */
export interface ChatSurfaceActions {
  /** Stops the active run; unset while no run is active. */
  stop?: () => void;
  /** Opens the composer's model picker; unset when the composer has none (a bot Chat). */
  openModelPicker?: () => void;
  /** False when an existing native shortcut already owns the chord. */
  modelPickerShortcut?: boolean;
}

/** Which entries the focused Chat surface offers. Stop and Mention come with every Chat composer. */
export interface ChatSurfaceCapabilities {
  modelPicker: boolean;
  modelPickerShortcut?: boolean;
}

export interface ChatSurfaceCommandEntry {
  id: string;
  title: string;
  group: string;
  shortcut?: string;
  keywords?: readonly string[];
  sheetOnly?: boolean;
}

/** Chat composer entries in Figma 3b.12 order. */
export function chatSurfaceCommandEntries(capabilities: ChatSurfaceCapabilities): ChatSurfaceCommandEntry[] {
  const entries: ChatSurfaceCommandEntry[] = [
    { id: "chat.stop", title: "Stop", group: "Chat", shortcut: "Escape", keywords: ["stop", "cancel", "interrupt", "run"] },
  ];
  if (capabilities.modelPicker) {
    entries.push({ id: "chat.model-picker", title: "Model picker", group: "Chat",
      shortcut: capabilities.modelPickerShortcut === false ? undefined : CHAT_MODEL_PICKER_SHORTCUT,
      keywords: ["model", "provider", "harness", "effort"],
    });
  }
  // A typed trigger, not a chord: the composer opens its picker on "@", so there is nothing to run from the palette.
  entries.push({ id: "chat.mention", title: "Mention", group: "Chat", shortcut: "@", sheetOnly: true });
  return entries;
}

/** The shell owns the physical key. Studio registers its palette action and the same displayed binding. */
export function useNewChatCommand(shortcut: string | undefined, openDraft: () => void): string | undefined {
  const open = useEffectEvent(openDraft);
  useEffect(() => studioCommands.register({
    id: "tabs.new-chat", title: "New chat", group: "Tabs", shortcut,
    keyBinding: "surface",
    run: () => open(),
  }), [shortcut]);
  return shortcut;
}

// ── The focused Chat surface ─────────────────────────────────────────────────
// One per host: the Chat tab that is active. A surface claims it while enabled and releases it only if still the owner,
// so switching between Chat tabs in one commit never drops the commands.

interface ActiveSurface {
  actions: { current: ChatSurfaceActions };
  key: "chat" | "chat-with-model-picker" | "chat-with-unbound-model-picker";
}

let active: ActiveSurface | null = null;
const listeners = new Set<() => void>();

function publish(): void {
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size >= MAX_REGISTRY_LISTENERS) {
    console.warn("[studio] Chat shortcut listener limit reached");
    return () => undefined;
  }
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function activeKey(): string {
  return active?.key ?? "";
}

function runEntry(id: string): void {
  const actions = active?.actions.current;
  if (!actions) return;
  if (id === "chat.stop") actions.stop?.();
  else if (id === "chat.model-picker") actions.openModelPicker?.();
}

/**
 * Registers the focused Chat surface's entries; call once per host, beside `useMasterChatCommands`. Registered again
 * only when the offered entries change (another Chat tab gaining or losing its model picker), never per render or run.
 */
export function useChatSurfaceCommands(): void {
  const key = useSyncExternalStore(subscribe, activeKey, activeKey);
  useEffect(() => {
    if (!key) return;
    const unregister = chatSurfaceCommandEntries({ modelPicker: key !== "chat", modelPickerShortcut: key === "chat-with-model-picker" })
      .filter((entry) => !studioCommands.get(entry.id))
      .map((entry) => studioCommands.register({ ...entry, keyBinding: "surface", run: () => runEntry(entry.id) }));
    return () => { for (const dispose of unregister) dispose(); };
  }, [key]);
}

// ── Keys ─────────────────────────────────────────────────────────────────────

/** A menu, list or dialog takes Escape for itself; so does an open popup's trigger. */
const MENU = '[role="menu"], [role="menubar"], [role="listbox"], [role="dialog"], [role="alertdialog"]';
const OPEN_POPUP = '[aria-haspopup]:not([aria-haspopup="false"])[aria-expanded="true"]';

export function isNewChatModalOpen(doc: Document): boolean {
  return Boolean(doc.querySelector('dialog[open], :is([role="dialog"], [role="alertdialog"])[data-state="open"], [aria-modal="true"]'));
}

interface SurfaceKeyEvent {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  defaultPrevented: boolean;
  isComposing?: boolean;
  target: EventTarget | null;
}

/**
 * What a key pressed inside `scope` (the Chat composer region) does. Keys from outside it (a terminal, the side chat,
 * a popover portaled out of the composer) do nothing. Escape stops the run only when nothing took it first: an open
 * menu or popover closes before a run is ever stopped.
 */
export function chatSurfaceKeyFor(event: SurfaceKeyEvent, scope: Element, mac = isMacPlatform()): "stop" | "model-picker" | null {
  if (event.defaultPrevented || event.isComposing || event.repeat) return null;
  const target = event.target;
  if (!(target instanceof Element) || !scope.contains(target)) return null;
  if (matchesShortcut(event, platformShortcut(CHAT_MODEL_PICKER_SHORTCUT, mac), mac)) return "model-picker";
  if (event.key !== "Escape" || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
  if (target.closest(MENU) || scope.querySelector(OPEN_POPUP)) return null;
  return "stop";
}

/**
 * The focused Chat composer's keys: Esc stops the active run, ⌘⇧M opens the model picker. While `enabled` (Studio, this
 * Chat is the active tab) the surface also offers its entries to `useChatSurfaceCommands`.
 */
export function useChatSurfaceKeys(enabled: boolean, actions: ChatSurfaceActions): (event: ReactKeyboardEvent<HTMLElement>) => void {
  const latest = useRef<ActiveSurface["actions"]["current"]>({});
  useLayoutEffect(() => {
    latest.current = actions;
  });
  const key = !actions.openModelPicker ? "chat"
    : actions.modelPickerShortcut === false ? "chat-with-unbound-model-picker" : "chat-with-model-picker";
  useLayoutEffect(() => {
    if (!enabled) return;
    const surface: ActiveSurface = { actions: latest, key };
    active = surface;
    publish();
    return () => {
      if (active !== surface) return;
      active = null;
      publish();
    };
  }, [enabled, key]);
  return useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (!enabled) return;
    const native = event.nativeEvent;
    const action = chatSurfaceKeyFor({
      key: event.key, code: event.code, metaKey: event.metaKey, ctrlKey: event.ctrlKey, altKey: event.altKey, shiftKey: event.shiftKey,
      repeat: event.repeat, defaultPrevented: event.defaultPrevented || native.defaultPrevented, isComposing: native.isComposing, target: event.target,
    }, event.currentTarget);
    const run = action === "stop" ? latest.current.stop
      : action === "model-picker" && latest.current.modelPickerShortcut !== false ? latest.current.openModelPicker : undefined;
    if (!run) return;
    event.preventDefault();
    event.stopPropagation();
    run();
  }, [enabled]);
}
