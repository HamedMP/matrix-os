import type { DesktopCommand } from "@mos/client/host";
import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { appById } from "../apps/registry";
import { closeTopWindow, openApp } from "../desktop/windows";
import { markKeyboardInput } from "../input-modality";
import { setGoToOpen } from "../library/go-to";
import { setMode, toggleMode, useMode } from "../mode";
import { syncSidebarWithWindow, toggleSidebar } from "../shell/sidebar-state";
import { setThemePreference } from "../theme";
import { useWorld } from "../world";
import { binding, isTyping, modifierOf } from "./keymap";
import { activePlace, closeActivePlace, goToPlace, placeAt } from "./navigation";
import { setShortcutsOpen } from "./shortcuts-sheet";

const webMenu: Readonly<Record<string, DesktopCommand>> = {
  "⌘KeyB": "toggle-sidebar",
  "⌘Comma": "open-settings",
  "⌘KeyW": "close-tab",
};

const showHints = (event: KeyboardEvent | FocusEvent) => {
  const root = document.documentElement;
  const modifier = event instanceof KeyboardEvent && !isTyping(event.target) ? modifierOf(event) : "";
  if (modifier && modifier === binding("place")) root.dataset.hints = "place";
  else if (modifier && modifier === binding("computer")) root.dataset.hints = "computer";
  else delete root.dataset.hints;
};

export const useKeyboard = () => {
  const router = useRouter();
  const world = useWorld();
  const mode = useMode();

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
        else closeActivePlace(router);
      } else if (command === "mode-studio") setMode("studio");
      else if (command === "mode-desktop") setMode("desktop");
      else if (command === "appearance-system") setThemePreference("system");
      else if (command === "appearance-light") setThemePreference("light");
      else setThemePreference("dark");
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
      if (modifier === "⌘" && (event.code === "BracketLeft" || event.code === "BracketRight")) {
        event.preventDefault();
        if (event.code === "BracketLeft") router.history.back();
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

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", showHints);
    window.addEventListener("blur", showHints);
    return () => {
      stopMenu?.();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", showHints);
      window.removeEventListener("blur", showHints);
    };
  }, [router, world, mode]);
};
