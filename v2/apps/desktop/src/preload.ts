import { contextBridge, ipcRenderer } from "electron";
import type { DesktopBridge, DesktopCommand, DesktopPlatform, ThemePreference } from "@mos/client/host";

const platforms: readonly DesktopPlatform[] = ["darwin", "win32", "linux"];

const toPlatform = (value: string): DesktopPlatform => platforms.find((platform) => platform === value) ?? "linux";

const versionPrefix = "--mos-app-version=";
const appVersion = process.argv.find((arg) => arg.startsWith(versionPrefix))?.slice(versionPrefix.length) ?? "";

const bridge: DesktopBridge = Object.freeze({
  platform: toPlatform(process.platform),
  appVersion,
  setThemeSource: (preference: ThemePreference) => ipcRenderer.send("theme:set", preference),
  setSidebarCollapsed: (collapsed: boolean) => ipcRenderer.send("window:sidebar-collapsed", collapsed),
  closeWindow: () => ipcRenderer.send("window:close"),
  onCommand: (listener: (command: DesktopCommand) => void) => {
    const forward = (_event: Electron.IpcRendererEvent, command: DesktopCommand) => listener(command);
    ipcRenderer.on("command", forward);
    return () => ipcRenderer.removeListener("command", forward);
  },
});

contextBridge.exposeInMainWorld("matrixDesktop", bridge);
