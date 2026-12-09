import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * LOCAL ONLY (backend gap): Settings that have no gateway route yet are kept on this device so the
 * controls work. Each one names the route it needs in the settings journey report:
 *   newTerminal         -> needs a terminal default-launch setting (e.g. PUT /api/terminal/defaults)
 *   askBeforeCommands   -> needs a permission default (e.g. chat defaults permissionMode owner record)
 *   rememberModel       -> needs a chat-defaults "recall per project" switch
 *   askPayAsYouGo       -> needs AccountPool.askBeforePayAsYouGo on PUT /api/ai/accounts/pool
 *   keepAgentsRunning   -> needs a per-owner runtime policy route
 *   defaultComputer     -> needs an owner default-computer preference
 *   layout/motion/...   -> Appearance extras without a theme field (density, text size, reduce motion, material)
 */
export interface LocalPrefs {
  newTerminal: string;
  askBeforeCommands: boolean;
  rememberModel: boolean;
  askPayAsYouGo: boolean;
  keepAgentsRunning: boolean;
  defaultComputer: string;
  defaultView: string;
  density: string;
  textSize: string;
  terminalTheme: string;
  pinnedTerminalTheme: string;
  material: boolean;
  reduceMotion: boolean;
  wallpaper: string;
  /** 11.3 "If no accounts are left": needs a budgets field for the out-of-accounts action. */
  noAccountsLeft: string;
  /** 3g.10 CLI behaviour: needs an owner CLI preferences route. */
  cliOpenLinks: boolean;
  cliShellIntegration: boolean;
  /** 3g.11 rebinding: command id -> keys ("" = unbound). Needs a keybindings route to follow the owner across devices. */
  shortcuts: Record<string, string>;
  /** 3g.19 MCP approvals: needs an owner MCP approval-policy route (today per tool on each server). */
  mcpAskWrites: boolean;
  mcpAutoReadOnly: boolean;
  mcpCoordinators: boolean;
  set<K extends Exclude<keyof LocalPrefs, "set">>(key: K, value: LocalPrefs[K]): void;
}

export const useLocalPrefs = create<LocalPrefs>()(persist((set) => ({
  newTerminal: "shell",
  askBeforeCommands: true,
  rememberModel: true,
  askPayAsYouGo: true,
  keepAgentsRunning: true,
  defaultComputer: "primary",
  defaultView: "studio",
  density: "compact",
  textSize: "13",
  terminalTheme: "follow",
  pinnedTerminalTheme: "none",
  material: true,
  reduceMotion: false,
  wallpaper: "calm",
  noAccountsLeft: "pause-ask",
  cliOpenLinks: true,
  cliShellIntegration: true,
  shortcuts: {},
  mcpAskWrites: true,
  mcpAutoReadOnly: true,
  mcpCoordinators: false,
  set: (key, value) => set({ [key]: value } as Partial<LocalPrefs>),
}), { name: "studio-next.settings.local", version: 1 }));
