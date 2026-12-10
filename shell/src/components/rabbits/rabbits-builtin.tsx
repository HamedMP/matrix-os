"use client";

import type { ClientFlags } from "@matrix-os/client";
import { getShellMatrixClient } from "@/lib/matrix-client";
import { RABBITS_BUILTIN_PATH, RABBITS_HATCH_PATH } from "@matrix-os/ui/rabbits";
import { useCommandStore } from "@/stores/commands";
import { useWindowManager } from "@/hooks/useWindowManager";
import { registerBuiltinSurface } from "@/components/desktop/ws9-builtins";
import { ShellRabbitsTab } from "./RabbitsTab";

/** The Rabbits gallery window on Web Desktop and Web Canvas (WS-9 built-in registry). */
registerBuiltinSurface(RABBITS_BUILTIN_PATH, (props) => (
  <ShellRabbitsTab windowId={props.windowId} initialView={props.path === `${RABBITS_BUILTIN_PATH}:hatch` ? "hatch" : "gallery"} />
));
registerBuiltinSurface(RABBITS_HATCH_PATH, (props) => (
  <ShellRabbitsTab windowId={props.windowId} initialView="hatch" />
));

const COMMAND_IDS = ["action:open-rabbits", "action:new-rabbit"];

/**
 * "Open Rabbits" and "New rabbit" in the shell command palette, present exactly while WS-2's `system.describe` flags
 * (`client.flags`) have studio_v2 and studio_v2_rabbits on. Off, or before the first answer, Rabbits stays hidden
 * (never shown disabled). Returns a stop function that unsubscribes and removes the commands.
 */
export function registerRabbitsShellCommand(flags: ClientFlags = getShellMatrixClient().flags): () => void {
  let registered = false;
  const apply = () => {
    const on = flags.get("studio_v2") && flags.get("studio_v2_rabbits");
    if (on === registered) return;
    registered = on;
    if (!on) { useCommandStore.getState().unregister(COMMAND_IDS); return; }
    useCommandStore.getState().register([{
      id: "action:open-rabbits",
      label: "Open Rabbits",
      group: "Actions",
      keywords: ["rabbits", "agents", "hatch"],
      execute: () => { useWindowManager.getState().openWindow("Rabbits", RABBITS_BUILTIN_PATH, 0); },
    }, {
      id: "action:new-rabbit",
      label: "New rabbit",
      group: "Actions",
      keywords: ["rabbit", "hatch", "create", "agent"],
      execute: () => { useWindowManager.getState().openWindow("New rabbit", RABBITS_HATCH_PATH, 0); },
    }]);
  };
  const unsubscribe = flags.subscribe(apply);
  apply();
  if (!flags.loaded) void flags.refresh();
  return () => {
    unsubscribe();
    if (registered) useCommandStore.getState().unregister(COMMAND_IDS);
    registered = false;
  };
}

if (typeof window !== "undefined") registerRabbitsShellCommand();
