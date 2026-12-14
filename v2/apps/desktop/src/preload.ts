import { contextBridge, ipcRenderer } from "electron";
import type {
  DesktopBridge,
  DesktopCommand,
  DesktopFilesBridge,
  DesktopNotification,
  DesktopPlatform,
  filesChannels,
  ThemePreference,
} from "@mos/client/host";

const platforms: readonly DesktopPlatform[] = ["darwin", "win32", "linux"];

const toPlatform = (value: string): DesktopPlatform => platforms.find((platform) => platform === value) ?? "linux";

const versionPrefix = "--mos-app-version=";
const appVersion = process.argv.find((arg) => arg.startsWith(versionPrefix))?.slice(versionPrefix.length) ?? "";

const channels: typeof filesChannels = {
  list: "files:list",
  stat: "files:stat",
  readText: "files:read-text",
  writeText: "files:write-text",
  mediaUrl: "files:media-url",
  openWithSystem: "files:open-with-system",
};

const files: DesktopFilesBridge = Object.freeze({
  list: (request: unknown) => ipcRenderer.invoke(channels.list, request),
  stat: (request: unknown) => ipcRenderer.invoke(channels.stat, request),
  readText: (request: unknown) => ipcRenderer.invoke(channels.readText, request),
  writeText: (request: unknown) => ipcRenderer.invoke(channels.writeText, request),
  mediaUrl: (request: unknown) => ipcRenderer.invoke(channels.mediaUrl, request),
  openWithSystem: (request: unknown) => ipcRenderer.invoke(channels.openWithSystem, request),
});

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
  files,
  notify: (notification: DesktopNotification) => ipcRenderer.send("notification:show", notification),
  onNotificationClick: (listener: (tag: string) => void) => {
    const forward = (_event: Electron.IpcRendererEvent, tag: unknown) => {
      if (typeof tag === "string") listener(tag);
    };
    ipcRenderer.on("notification:click", forward);
    return () => ipcRenderer.removeListener("notification:click", forward);
  },
});

contextBridge.exposeInMainWorld("matrixDesktop", bridge);
