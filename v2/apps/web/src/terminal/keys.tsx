import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { appById } from "../apps/registry";
import { openApp } from "../desktop/windows";
import { modifierOf } from "../keyboard/keymap";
import { useWorld } from "../world";
import { newTerminal, terminalAppId } from "./actions";
import { AgentNotifications } from "./agent-notifications";
import { CloseTerminalDialog } from "./end-terminal";
import { noteTerminalsKeepRunning } from "./quit";
import { runPaneShortcut } from "./shortcuts";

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

  return (
    <>
      <CloseTerminalDialog />
      <AgentNotifications />
    </>
  );
};

export const runNewTerminal = (router: ReturnType<typeof useRouter>, world: Parameters<typeof newTerminal>[1]) =>
  newTerminal(router, world, openTerminalApp);
