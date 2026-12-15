import type { DesktopCommand } from "@mos/client/host";
import { useRouter } from "@tanstack/react-router";
import { useEffect, type RefObject } from "react";

import { appsComputer, focusAppsSearch } from "../apps/place";
import { appById } from "../apps/registry";
import { navigateApps, startAppChat } from "../apps/shell";
import { closeTopWindow, openApp } from "../desktop/windows";
import { setFinderOpen } from "../library/finder";
import { setMode, useMode } from "../mode";
import { syncSidebarWithWindow, toggleSidebar } from "../shell/sidebar-state";
import { thisComputer, workspaceKeyOf } from "../terminal/actions";
import { runNewTerminal } from "../terminal/keys";
import { quitEndingTerminals } from "../terminal/quit";
import { activeSessionTab, closeSessionTab, openSessionTab, sessionTabs } from "../terminal/session-tabs";
import { closeFocusedPane, focusedInTerminal } from "../terminal/shortcuts";
import { setThemePreference } from "../theme";
import { useTerminals, useWorld } from "../world";
import { binding, isTyping, modifierOf } from "./keymap";
import { activePlace, closeActivePlace, cyclePlace, goToPlace, placeAt, placeOfMatch } from "./navigation";
import { endQuickSelect, quickSelectTarget, quickTargetFor, startQuickSelect } from "./quick-select";
import { setShortcutsOpen } from "./shortcuts-sheet";

const webMenu: Readonly<Record<string, DesktopCommand>> = {
  "⌘KeyB": "toggle-sidebar",
  "⌘Comma": "open-settings",
  "⌘KeyW": "close-tab",
};

const inTerminal = (target: EventTarget | null) => target instanceof Element && target.closest(".xterm") !== null;

const typingText = (target: EventTarget | null) => isTyping(target) && !inTerminal(target);

const openOverlay = () => document.querySelector("[role=dialog],[role=alertdialog],[role=menu]") !== null;

const showHints = (event: KeyboardEvent | FocusEvent) => {
  if (quickSelectTarget()) return;
  const root = document.documentElement;
  const modifier =
    event instanceof KeyboardEvent &&
    !event.isComposing &&
    (event.metaKey || !typingText(event.target)) &&
    !openOverlay()
      ? modifierOf(event)
      : "";
  if (modifier && modifier === binding("place")) root.dataset.hints = "place";
  else if (modifier && modifier === binding("session")) root.dataset.hints = "session";
  else if (modifier && modifier === binding("computer")) root.dataset.hints = "computer";
  else delete root.dataset.hints;
};

export const useKeyboard = (appsSearch?: RefObject<HTMLInputElement | null>) => {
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
    const closeLeftTab = () => {
      const active = activeSessionTab(router, world);
      if (active) closeSessionTab(router, world, active);
    };
    const run = (command: DesktopCommand) => {
      if (command === "toggle-sidebar") {
        if (!onDesktop) toggleSidebar();
      } else if (command === "open-settings") openSettings();
      else if (command === "close-tab") {
        if (onDesktop) closeTopWindow();
        else if (closeFocusedPane()) return;
        else if (binding("place") === "⌘") closeActivePlace(router);
        else if (binding("session") === "⌘") closeLeftTab();
      } else if (command === "mode-studio") setMode("studio");
      else if (command === "mode-desktop") setMode("desktop");
      else if (command === "appearance-system") setThemePreference("system");
      else if (command === "appearance-light") setThemePreference("light");
      else if (command === "appearance-dark") setThemePreference("dark");
      else if (command === "new-terminal") runNewTerminal(router, world);
      else if (command === "quit-end-terminals") {
        const local = thisComputer(world);
        if (local) quitEndingTerminals(terminals, workspaceKeyOf(local.id));
      }
    };

    const desktop = window.matrixDesktop;
    if (onDesktop) desktop?.setSidebarCollapsed(false);
    else syncSidebarWithWindow();
    const stopMenu = desktop?.onCommand((command) => {
      run(command);
    });

    const onAppsKey = (event: KeyboardEvent) => {
      if (onDesktop || event.defaultPrevented || event.isComposing || modifierOf(event) !== "⌘") return;
      if (event.code !== "KeyK" && event.code !== "KeyN") return;
      const place = placeOfMatch(router.state.matches.at(-1));
      if (place?.kind !== "apps" && place?.kind !== "installed-app") return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || openOverlay()) return;
      const location = place.kind === "apps" ? place.search : { computerId: place.computerId };
      if (event.code === "KeyK") {
        focusAppsSearch(appsSearch?.current, location, (search) => void navigateApps(router, search));
      } else {
        const computer = appsComputer(world.computers, location.computerId);
        if (computer) void startAppChat(router, computer.id);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      showHints(event);
      if (event.isComposing || event.defaultPrevented) return;
      const modifier = modifierOf(event);
      const typing = isTyping(event.target);
      const digit = /^Digit[0-9]$/.test(event.code) ? Number(event.code.slice(5)) : -1;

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
        setFinderOpen(true);
        return;
      }
      if (event.code === "KeyW" && modifier !== "⌘" && !event.repeat) {
        if (modifier === binding("place")) {
          event.preventDefault();
          closeActivePlace(router);
          return;
        }
        if (modifier === binding("session")) {
          event.preventDefault();
          closeLeftTab();
          return;
        }
      }
      if (digit >= 1 && modifier === binding("session") && !typingText(event.target)) {
        const tab = sessionTabs(world)[digit - 1];
        if (!tab) return;
        event.preventDefault();
        openSessionTab(router, tab);
        return;
      }
      if (modifier === "⌘" && (event.code === "BracketLeft" || event.code === "BracketRight")) {
        if (typing || focusedInTerminal()) return;
        event.preventDefault();
        if (event.code === "BracketLeft") router.history.back();
        else router.history.forward();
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
            if (computer)
              void router.navigate({
                to: "/computers/$computerId",
                params: { computerId: computer.id },
                search: { view: "overview" },
              });
          } else if (quick === "project") {
            const project = world.projects[index];
            if (project) void router.navigate({ to: "/projects/$projectId", params: { projectId: project.id } });
          } else {
            const space = world.spaces[index];
            if (space)
              void router.navigate({
                to: "/spaces/$spaceId",
                params: { spaceId: space.id },
                search: { view: "overview" },
              });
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
        void router.navigate({
          to: "/computers/$computerId",
          params: { computerId: computer.id },
          search: { view: "overview" },
        });
        return;
      }
      if (digit === 0 && modifier === "⌥" && !typingText(event.target)) {
        event.preventDefault();
        void router.navigate({ to: "/computers", search: { view: "overview" } });
        return;
      }
      if (digit === 0 && modifier === "⌘") {
        event.preventDefault();
        const active = activePlace(router);
        const home = world.computers.find((computer) => computer.isThisComputer);
        const computerId = active?.kind === "computer" ? active.computerId : home?.id;
        if (computerId)
          void router.navigate({ to: "/computers/$computerId", params: { computerId }, search: { view: "overview" } });
      }
    };

    const cancelQuick = () => {
      if (quickSelectTarget()) endQuickSelect();
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("keydown", onAppsKey);
    window.addEventListener("pointerdown", cancelQuick, true);
    window.addEventListener("keyup", showHints);
    window.addEventListener("blur", showHints);
    return () => {
      stopMenu?.();
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keydown", onAppsKey);
      window.removeEventListener("pointerdown", cancelQuick, true);
      window.removeEventListener("keyup", showHints);
      window.removeEventListener("blur", showHints);
    };
  }, [router, world, mode, terminals, appsSearch]);
};
