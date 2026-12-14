import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { appById } from "../apps/registry";
import { openApp } from "../desktop/windows";
import { modifierOf } from "../keyboard/keymap";
import { useWorld } from "../world";
import { newTerminal, terminalAppId, thisComputer, workspaceKeyOf } from "./actions";
import { EndTerminalDialog, requestEndTerminal } from "./end-terminal";
import { noteTerminalsKeepRunning } from "./quit";
import { focusedPane, reopenLastClosed, runPaneShortcut } from "./shortcuts";

const openTerminalApp = () => {
  const app = appById(terminalAppId);
  if (app) openApp(app);
};

export const TerminalKeys = () => {
  const router = useRouter();
  const world = useWorld();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (modifierOf(event) === "⌘" && event.code === "KeyT") {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) newTerminal(router, world, openTerminalApp);
        return;
      }
      if (modifierOf(event) === "⌘⌥" && event.code === "KeyW") {
        const target = focusedPane();
        if (!target) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) requestEndTerminal(target.key, target.paneId);
        return;
      }
      if (modifierOf(event) === "⌘⇧" && event.code === "KeyT") {
        const computer = thisComputer(world);
        if (!computer) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat || !reopenLastClosed(workspaceKeyOf(computer.id))) return;
        void router.navigate({ to: "/computers/$computerId", params: { computerId: computer.id } });
        return;
      }
      runPaneShortcut(event);
    };
    window.addEventListener("keydown", onKeyDown, true);
    const stopCommands = window.matrixDesktop?.onCommand((command) => {
      if (command === "quit-hint") noteTerminalsKeepRunning();
    });
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      stopCommands?.();
    };
  }, [router, world]);

  return <EndTerminalDialog />;
};

export const runNewTerminal = (router: ReturnType<typeof useRouter>, world: Parameters<typeof newTerminal>[1]) =>
  newTerminal(router, world, openTerminalApp);
