"use client";

import { createRabbitsClient, RABBITS_BUILTIN_PATH, RABBITS_HATCH_PATH } from "@matrix-os/ui/rabbits";
import { getGatewayUrl } from "@/lib/gateway";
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

/**
 * Adds "Open Rabbits" to the shell command palette once the gateway confirms
 * studio_v2 + studio_v2_rabbits (swarm-stub: client.flags.get from WS-2; the
 * command moves to WS-3 registerStudioCommand when the Studio shell renders it).
 */
let registration: Promise<void> | null = null;
export function registerRabbitsShellCommand(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  registration ??= createRabbitsClient({ baseUrl: getGatewayUrl() }).list({ default: true, limit: 1 }).then(() => {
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
  }, (error: unknown) => {
    // Flag off or gateway unreachable: Rabbits stays hidden (never shown disabled).
    console.info("[rabbits] not available on this computer", error instanceof Error ? error.name : "UnknownError");
  });
  return registration;
}
void registerRabbitsShellCommand();
