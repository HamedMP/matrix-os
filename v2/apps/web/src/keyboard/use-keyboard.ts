import type { DesktopCommand } from "@mos/client/host";
import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { appById } from "../apps/registry";
import { closeTopWindow, openApp } from "../desktop/windows";
import { markKeyboardInput } from "../input-modality";
import { setGoToOpen } from "../library/go-to";
import { setMode, toggleMode, useMode } from "../mode";
import { syncSidebarWithWindow, toggleSidebar } from "../shell/sidebar-state";
import { runNewTerminal } from "../terminal/keys";
import { quitEndingTerminals } from "../terminal/quit";
import { closeFocusedPane } from "../terminal/shortcuts";
import { setThemePreference } from "../theme";
import { useTerminals, useWorld } from "../world";
import { binding, isTyping, modifierOf } from "./keymap";
import { activePlace, closeActivePlace, cyclePlace, goToPlace, placeAt } from "./navigation";
import { endQuickSelect, quickSelectTarget, quickTargetFor, startQuickSelect } from "./quick-select";
import { setShortcutsOpen } from "./shortcuts-sheet";

const webMenu: Readonly<Record<string, DesktopCommand>> = {
  "⌘KeyB": "toggle-sidebar",
  "⌘Comma": "open-settings",
  "⌘KeyW": "close-tab",
};

const showHints = (event: KeyboardEvent | FocusEvent) => {
  if (quickSelectTarget()) return;
  const root = document.documentElement;
  const modifier =
    event instanceof KeyboardEvent && (event.metaKey || !isTyping(event.target)) ? modifierOf(event) : "";
  if (modifier && modifier === binding("place")) root.dataset.hints = "place";
  else if (modifier && modifier === binding("computer")) root.dataset.hints = "computer";
  else delete root.dataset.hints;
};

export const useKeyboard = () => {
  const router = useRouter();
  const world = useWorld();
  const mode = useMode();
  const terminals = useTerminals();

  useEffect(() => {
    const onDesktop = mode === "desktop";
    const openSettings = () => {
      const settings = appById("settings");
      if (onDesktop && settings) openApp(settings);
      else void router.navigate({ to: "/settings" });
    };
    const run = (command: DesktopCommand) => {
      if (command === "toggle-sidebar") {
        if (!onDesktop) toggleSidebar();
      } else if (command === "open-settings") openSettings();
      else if (command === "close-tab") {
        if (onDesktop) closeTopWindow();
        else if (!closeFocusedPane()) closeActivePlace(router);
      } else if (command === "mode-studio") setMode("studio");
      else if (command === "mode-desktop") setMode("desktop");
      else if (command === "appearance-system") setThemePreference("system");
      else if (command === "appearance-light") setThemePreference("light");
      else if (command === "appearance-dark") setThemePreference("dark");
      else if (command === "new-terminal") runNewTerminal(router, world);
      else if (command === "quit-end-terminals") void quitEndingTerminals(terminals);
    };

    const desktop = window.matrixDesktop;
    if (onDesktop) desktop?.setSidebarCollapsed(false);
    else syncSidebarWithWindow();
    const stopMenu = desktop?.onCommand((command) => {
      markKeyboardInput();
      run(command);
    });

    const onKeyDown = (event: KeyboardEvent) => {
      showHints(event);
      if (event.isComposing || event.defaultPrevented) return;
      const modifier = modifierOf(event);
      const typing = isTyping(event.target);
      const digit = /^Digit[0-9]$/.test(event.code) ? Number(event.code.slice(5)) : -1;

      if (modifier === "⌘⇧" && event.code === "KeyD") {
        event.preventDefault();
        if (!event.repeat) toggleMode();
        return;
      }
      const menuCommand = desktop ? undefined : webMenu[`${modifier}${event.code}`];
      if (menuCommand) {
        event.preventDefault();
        if (!event.repeat) run(menuCommand);
        return;
      }
      if (!typing && event.key === "?" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      if (onDesktop) return;
      if (modifier === "⌘" && event.code === "KeyK") {
        event.preventDefault();
        setGoToOpen(true);
        return;
      }
      const quick = quickSelectTarget();
      if (quick) {
        if (event.key === "Escape") {
          event.preventDefault();
          endQuickSelect();
          return;
        }
        if (digit >= 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
          event.preventDefault();
          endQuickSelect();
          const index = digit - 1;
          if (quick === "computer") {
            const computer = world.computers[index];
            if (computer) void router.navigate({ to: "/computers/$computerId", params: { computerId: computer.id } });
          } else if (quick === "project") {
            const project = world.projects[index];
            if (project) void router.navigate({ to: "/projects/$projectId", params: { projectId: project.id } });
          } else {
            const space = world.spaces[index];
            if (space) void router.navigate({ to: "/spaces/$spaceId", params: { spaceId: space.id } });
          }
          return;
        }
        if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) endQuickSelect();
      }
      const quickTarget = quickTargetFor(event.code);
      if (quickTarget && ((modifier === "⌥" && !typing) || modifier === "⌘⇧")) {
        event.preventDefault();
        if (!event.repeat) startQuickSelect(quickTarget);
        return;
      }
      if (event.code === "Tab" && event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault();
        cyclePlace(router, event.shiftKey ? -1 : 1);
        return;
      }
      if (modifier === "⌘⌥" && (event.code === "ArrowLeft" || event.code === "ArrowRight")) {
        event.preventDefault();
        if (event.code === "ArrowLeft") router.history.back();
        else router.history.forward();
        return;
      }
      if (digit >= 1 && modifier === binding("place")) {
        const place = placeAt(digit - 1);
        if (!place) return;
        event.preventDefault();
        void goToPlace(router, place);
        return;
      }
      if (digit >= 1 && modifier === binding("computer")) {
        const computer = world.computers[digit - 1];
        if (!computer) return;
        event.preventDefault();
        void router.navigate({ to: "/computers/$computerId", params: { computerId: computer.id } });
        return;
      }
      if (digit === 0 && modifier === "⌘") {
        event.preventDefault();
        const active = activePlace(router);
        const home = world.computers.find((computer) => computer.isThisComputer);
        const computerId = active?.kind === "computer" ? active.computerId : home?.id;
        if (computerId) void router.navigate({ to: "/computers/$computerId", params: { computerId } });
      }
    };

    const cancelQuick = () => {
      if (quickSelectTarget()) endQuickSelect();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", cancelQuick, true);
    window.addEventListener("keyup", showHints);
    window.addEventListener("blur", showHints);
    return () => {
      stopMenu?.();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", cancelQuick, true);
      window.removeEventListener("keyup", showHints);
      window.removeEventListener("blur", showHints);
    };
  }, [router, world, mode, terminals]);
};
