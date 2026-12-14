"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { isMacPlatform } from "../../primitives/primitive-model.js";
import {
  defaults, preferencesChanged, reloadBindings, windowTabs,
  type Bindings, type WindowTabs,
} from "./preferences.js";
import {
  choiceDigit, editing, hintMode, libraryAction, libraryKeyInput, modifier, nativeLibraryAction,
  type HintMode, type KeyEnvironment, type LibraryAction, type QuickSelection,
} from "./shortcuts.js";

export interface LibraryKeysOptions {
  /** Mount once per Studio view, including separately opened place windows. */
  enabled?: boolean;
  browser?: boolean;
  detached?: boolean;
  directoryShortcuts?: boolean;
  onAction: (action: LibraryAction) => void;
  /** Use the exact visible order, including grouping and collapsed rows. Index is zero-based. */
  onChoice: (index: number, kind: QuickSelection) => boolean;
}

interface Preferences {
  bindings: Bindings;
  windowPosition: WindowTabs;
}

const initialPreferences: Preferences = { bindings: defaults, windowPosition: "top" };
const modifierKeys = ["Meta", "Alt", "Control", "Shift"];
const popupSelector = '[role="dialog"]:not([data-state="closed"]), [role="menu"], [role="listbox"], dialog[open]';

export function useLibraryKeys({ enabled = true, browser, detached, directoryShortcuts = true, onAction, onChoice }: LibraryKeysOptions) {
  const [{ bindings, windowPosition }, setPreferences] = useState(initialPreferences);
  const [hint, setHint] = useState<HintMode>("");
  const [quick, setQuick] = useState<QuickSelection | null>(null);
  const quickRef = useRef<QuickSelection | null>(null);

  function cancelQuick() {
    if (!quickRef.current) return;
    quickRef.current = null;
    setQuick(null);
  }

  function canRun(action: LibraryAction) {
    return directoryShortcuts || action.type !== "view" || !("section" in action.target);
  }

  function run(action: LibraryAction) {
    // Match the shared Library motion controller for native menu commands as well as DOM events.
    document.documentElement.dataset.stLibInput = "key";
    if (action.type === "view") {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      const selection = "kind" in action.target ? "session" : "directory";
      quickRef.current = selection;
      setQuick(selection);
    } else {
      cancelQuick();
    }
    onAction(action);
  }

  const onNativeCommand = useEffectEvent((event: Event) => {
    if (browser || event.defaultPrevented || !(event instanceof CustomEvent) || typeof event.detail?.id !== "string") return;
    const action = nativeLibraryAction(event.detail.id, bindings, detached);
    if (!action || !canRun(action)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    run(action);
  });

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const root = document.documentElement;
    const popup = document.querySelector(popupSelector);
    const typing = editing(event.target);
    const prompt = event.target instanceof Element && Boolean(event.target.closest(".prompt, [data-library-prompt]"));
    const environment: KeyEnvironment = { browser, mac: isMacPlatform(), detached, typing, prompt };
    const physical = libraryKeyInput(event, environment);
    const held = modifier(physical);
    const ready = !popup && !event.defaultPrevented && !event.isComposing;
    const reserved = browser && held === "Meta";
    const nextHint = ready && !reserved ? hintMode(physical, typing && !prompt, bindings, detached) : "";
    setHint(nextHint);
    if (nextHint) root.dataset.hints = nextHint;
    else delete root.dataset.hints;
    root.toggleAttribute("data-places", directoryShortcuts && ready && !typing && held === bindings.directory);
    root.toggleAttribute("data-editing", Boolean(nextHint) && typing);
    if (event.type !== "keydown" || event.defaultPrevented || event.isComposing) return;

    const terminal = event.target instanceof Element && Boolean(event.target.closest(".xterm, .xterm-helper-textarea, [data-terminal]"));
    if (terminal && modifier(event) === "Ctrl" && (event.code === "KeyK" || event.code === "KeyB")) return;
    const action = libraryAction(event, bindings, environment);
    if (popup) {
      // Session creation dismisses Library's nonmodal flyout through the same host action as the native menu.
      const startsSession = (action?.type === "chat" || action?.type === "terminal") && popup.matches(".st-lib-flyout");
      const controlsKeyFlyout = (action?.type === "close" || action?.type === "settings") && popup.matches(".st-lib-key-flyout");
      if (!startsSession && !controlsKeyFlyout) return;
    }

    const selection = quickRef.current;
    const digit = choiceDigit(event, selection !== null, typing);
    if (digit !== undefined && selection) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat && onChoice(digit - 1, selection)) cancelQuick();
      return;
    }
    if (selection && !modifierKeys.includes(event.key)) {
      cancelQuick();
      if (action?.type === "escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
    }
    if (!action || !canRun(action)) return;
    if (action.type === "escape" && (terminal || (event.target instanceof Element && event.target.closest(".st-inline-create")))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) run(action);
  });

  const onCancel = useEffectEvent(cancelQuick);
  useEffect(() => {
    const refresh = () => setPreferences({ bindings: reloadBindings(), windowPosition: windowTabs() });
    refresh();
    window.addEventListener("storage", refresh);
    window.addEventListener(preferencesChanged, refresh);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener(preferencesChanged, refresh);
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const clearHints = () => {
      const root = document.documentElement;
      delete root.dataset.hints;
      root.removeAttribute("data-places");
      root.removeAttribute("data-editing");
      setHint("");
    };
    const clear = () => {
      clearHints();
      onCancel();
    };
    const key = (event: KeyboardEvent) => onKey(event);
    const native = (event: Event) => onNativeCommand(event);
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    window.addEventListener("blur", clear);
    document.addEventListener("click", clear, true);
    window.addEventListener("studio-library-command", native);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
      window.removeEventListener("blur", clear);
      document.removeEventListener("click", clear, true);
      window.removeEventListener("studio-library-command", native);
      clear();
    };
  }, [enabled]);

  return { bindings, windowPosition, hint, quick, cancelQuick };
}
