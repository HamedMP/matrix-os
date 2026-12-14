import type { WallpaperPhoto } from "@mos/contracts";

import type { DesktopFilesBridge } from "./files/port.ts";
import type { DesktopComputersBridge } from "./computers/bridge.ts";
import type { DesktopTerminalBridge } from "./local/bridge.ts";

export { filesChannels, type DesktopFilesBridge, type FilesMethod } from "./files/port.ts";
export { terminalChannels, type DesktopTerminalBridge } from "./local/bridge.ts";
export { computersChannels, type DesktopComputersBridge } from "./computers/bridge.ts";

export type DesktopPlatform = "darwin" | "win32" | "linux";

export type ThemePreference = "system" | "light" | "dark";

export const themePreferences: readonly ThemePreference[] = ["system", "light", "dark"];

export const desktopCommands = [
  "toggle-sidebar",
  "open-settings",
  "close-tab",
  "appearance-system",
  "appearance-light",
  "appearance-dark",
  "mode-studio",
  "mode-desktop",
  "quit-hint",
  "new-terminal",
  "quit-end-terminals",
] as const;

export type DesktopCommand = (typeof desktopCommands)[number];

export type DesktopNotification = { readonly title: string; readonly body: string; readonly tag: string };

export type DesktopBridge = {
  readonly platform: DesktopPlatform;
  readonly chooseWallpaperPhoto: () => Promise<WallpaperPhoto>;
  readonly appVersion: string;
  readonly setThemeSource: (preference: ThemePreference) => void;
  readonly setSidebarCollapsed: (collapsed: boolean) => void;
  readonly closeWindow: () => void;
  readonly onCommand: (listener: (command: DesktopCommand) => void) => () => void;
  readonly files: DesktopFilesBridge;
  readonly notify: (notification: DesktopNotification) => void;
  readonly onNotificationClick: (listener: (tag: string) => void) => () => void;
  readonly terminal: DesktopTerminalBridge;
  readonly computers: DesktopComputersBridge;
};

export type Host = { readonly kind: "web" } | ({ readonly kind: "desktop" } & DesktopBridge);

declare global {
  interface Window {
    readonly matrixDesktop?: DesktopBridge;
  }
}

export const currentHost = (): Host =>
  window.matrixDesktop ? { kind: "desktop", ...window.matrixDesktop } : { kind: "web" };
