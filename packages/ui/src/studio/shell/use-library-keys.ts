import { useEffect, useEffectEvent, type Dispatch, type SetStateAction } from "react";
import { directories, libraryCommand, views, type LibraryState } from "./LibraryContext.js";
import { interpret, modifier, type Intent, type Row } from "./library-navigation.js";
import { isMacPlatform } from "../primitives/primitive-model.js";
import { STUDIO_SIDEBAR_ALL } from "../model/sidebar-v1.js";

export function useLibraryKeys(lib: LibraryState, setHint: Dispatch<SetStateAction<Row | undefined>>, cancel: () => void) {
  function run({ target, key }: Intent) {
    const index = Number(key) - 1;
    if (target === "view") lib.show(views[index]!, true);
    else if (target === "directory") lib.show(directories["CPS".indexOf(key)]!, true);
    else if (target === "history") lib.history(key === "BracketLeft" ? -1 : 1);
    else if (target === "overview") {
      if (lib.activeTop) lib.onActivate(lib.activeTop);
      else lib.show(null);
    } else if (target === "computer" || target === "space") {
      if (key === "0") {
        lib.show(null);
        lib.onSelect(STUDIO_SIDEBAR_ALL);
      } else {
        const list = target === "computer" ? lib.scopes.Computers : lib.scopes.Spaces;
        const row = list[index] ?? (key === "9" ? list.at(-1) : undefined);
        if (row) lib.choose(row);
      }
    } else if (key === "W") {
      if (target === "top" && (lib.page || lib.folder?.controller.request)) lib.show(null);
      else {
        const active = target === "top" ? (lib.activeTop ?? lib.activeLeft) : lib.activeLeft;
        if (active) lib.onClose(active);
      }
    } else {
      const list = target === "top" && !lib.top.length ? lib.left : lib[target];
      const tab = list[index] ?? (key === "9" ? list.at(-1) : undefined);
      if (tab) lib.onActivate(tab.id);
    }
  }
  const native = useEffectEvent((e: Event) => {
    if (lib.disabled || !(e instanceof CustomEvent)) return;
    const { id, activeId } = e.detail ?? {};
    if (typeof id !== "string") return;
    const match = /^app\.switch-([1-9])$/.exec(id);
    if (match) run(interpret(lib.keys, "Meta", "Digit" + match[1], false)!);
    else if (id === "tabs.close") {
      // Let the host close an in-flight focus change or a split terminal pane.
      if (
        !lib.project &&
        !lib.page &&
        !lib.folder?.controller.request &&
        (activeId !== lib.activeId || (!lib.top.length && lib.keys.top === "Meta"))
      )
        return;
      const intent = interpret(lib.keys, "Meta", "KeyW", false);
      if (intent) run(intent);
      else return;
    } else if (id === "tabs.new" || id === "tabs.new-context") {
      lib.show(null);
      if (id === "tabs.new") lib.onNew();
      else lib.onNewChat();
    } else return;
    e.preventDefault();
  });
  const onEvent = useEffectEvent((e: KeyboardEvent) => {
    if (e.type === "keyup" && /^(Meta|Alt|Control)/.test(e.code)) {
      setHint(undefined);
      return;
    }
    if (
      lib.disabled ||
      e.defaultPrevented ||
      e.isComposing ||
      document.querySelector('[role="dialog"]:not(.st-library-folder),[role="menu"],[role="listbox"],dialog[open]')
    ) {
      setHint(undefined);
      return;
    }
    // xterm uses a hidden textarea. Reserve Library shortcuts there while
    // leaving Option characters and composition alone in actual text editors.
    const typing = e.target instanceof HTMLElement && !e.target.matches(".xterm-helper-textarea") &&
      (e.target.isContentEditable || e.target.matches("input,textarea,select"));
    const raw = modifier(e);
    const mod =
      lib.browser && !isMacPlatform()
        ? raw === "Ctrl"
          ? "Meta"
          : raw === "Meta"
            ? "Ctrl"
            : raw === "Ctrl+Alt"
              ? "Meta+Alt"
              : raw
        : raw;
    setHint(
      typing && mod === "Alt"
        ? undefined
        : (["top", "left", "computer", "space"] as const).find((row) => lib.keys[row] === mod),
    );
    if (e.type !== "keydown") return;
    let action: (() => void) | undefined;
    if (lib.quick && !mod && !typing && /^Digit[1-9]$/.test(e.code)) {
      action = lib.jump.current[Number(e.code.slice(-1)) - 1];
    } else if (e.code === "Escape" && (lib.page || lib.folder?.controller.request))
      action = lib.quick ? cancel : () => lib.show(null);
    else {
      const intent = interpret(lib.keys, mod, e.code, typing);
      if (intent) action = () => run(intent);
      if (lib.browser && mod === "Alt+Shift" && (e.code === "KeyN" || e.code === "KeyT"))
        action = e.code === "KeyT" ? lib.onNew : lib.onNewChat;
    }
    if (!action) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) action();
  });
  const cancelQuick = useEffectEvent(cancel);
  useEffect(() => {
    const root = document.documentElement;
    const keyboard = () => {
      root.dataset.libraryInput = "keyboard";
    };
    const pointer = () => {
      root.dataset.libraryInput = "pointer";
      setHint(undefined);
      cancelQuick();
    };
    window.addEventListener("keydown", keyboard, true);
    window.addEventListener("pointerdown", pointer, true);
    const clear = () => setHint(undefined);
    const key = (e: KeyboardEvent) => onEvent(e);
    const command = (e: Event) => native(e);
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    window.addEventListener("blur", clear);
    window.addEventListener(libraryCommand, command);
    return () => {
      window.removeEventListener("keydown", keyboard, true);
      window.removeEventListener("pointerdown", pointer, true);
      delete root.dataset.libraryInput;
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
      window.removeEventListener("blur", clear);
      window.removeEventListener(libraryCommand, command);
    };
  }, [setHint]);
}
