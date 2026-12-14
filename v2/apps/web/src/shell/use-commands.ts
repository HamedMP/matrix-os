import type { DesktopCommand } from "@mos/client/host";
import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { markKeyboardInput } from "../input-modality";
import { setThemePreference } from "../theme";
import { useWorld } from "../world";
import { syncSidebarWithWindow, toggleSidebar } from "./sidebar-state";

type Chord = { readonly meta: boolean; readonly ctrl: boolean; readonly alt: boolean };

const is = (event: KeyboardEvent, expected: Chord) =>
  !event.shiftKey &&
  event.metaKey === expected.meta &&
  event.ctrlKey === expected.ctrl &&
  event.altKey === expected.alt;

const command = { meta: true, ctrl: false, alt: false };
const computerChord = { meta: true, ctrl: true, alt: false };

const menuShortcuts: { readonly code: string; readonly chord: Chord; readonly command: DesktopCommand }[] = [
  { code: "KeyB", chord: command, command: "toggle-sidebar" },
  { code: "Comma", chord: command, command: "open-settings" },
];

const showHints = (event: KeyboardEvent) => {
  const root = document.documentElement;
  if (event.type !== "blur" && is(event, computerChord)) root.dataset.hints = "computer";
  else delete root.dataset.hints;
};

export const useCommands = () => {
  const router = useRouter();
  const world = useWorld();

  useEffect(() => {
    const run = (name: DesktopCommand) => {
      if (name === "toggle-sidebar") toggleSidebar();
      else if (name === "open-settings") void router.navigate({ to: "/settings" });
      else if (name === "appearance-system") setThemePreference("system");
      else if (name === "appearance-light") setThemePreference("light");
      else setThemePreference("dark");
    };

    const desktop = window.matrixDesktop;
    syncSidebarWithWindow();
    const stopMenu = desktop?.onCommand((name) => {
      markKeyboardInput();
      run(name);
    });

    const onKeyDown = (event: KeyboardEvent) => {
      showHints(event);
      if (event.isComposing || event.repeat) return;
      if (!desktop) {
        const menu = menuShortcuts.find((entry) => entry.code === event.code && is(event, entry.chord));
        if (menu) {
          event.preventDefault();
          run(menu.command);
          return;
        }
      }
      if (is(event, command) && (event.code === "BracketLeft" || event.code === "BracketRight")) {
        event.preventDefault();
        if (event.code === "BracketLeft") router.history.back();
        else router.history.forward();
        return;
      }
      if (is(event, computerChord) && /^Digit[1-9]$/.test(event.code)) {
        const computer = world.computers[Number(event.code.slice(5)) - 1];
        if (!computer) return;
        event.preventDefault();
        void router.navigate({ to: "/computers/$computerId", params: { computerId: computer.id } });
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", showHints);
    window.addEventListener("blur", showHints as () => void);
    return () => {
      stopMenu?.();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", showHints);
      window.removeEventListener("blur", showHints as () => void);
    };
  }, [router, world]);
};

export const chordLabel = (value: Chord) => `${value.ctrl ? "⌃" : ""}${value.alt ? "⌥" : ""}${value.meta ? "⌘" : ""}`;
export const computerChordLabel = chordLabel(computerChord);
