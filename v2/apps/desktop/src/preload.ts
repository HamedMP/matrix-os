import { contextBridge, ipcRenderer } from "electron";
import type {
  DesktopBridge,
  DesktopCommand,
  DesktopFilesBridge,
  DesktopNotification,
  DesktopPlatform,
  DesktopTerminalBridge,
  filesChannels,
  terminalChannels,
  ThemePreference,
} from "@mos/client/host";
import type { chatChannels, chatPortMessage, DesktopChatBridge } from "@mos/client/chat";
import type { PortRole, terminalPortMessage, wallpaperPhotoChannel } from "@mos/contracts";

import { computersBridge } from "./computers/preload.ts";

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
  create: "files:create",
  rename: "files:rename",
  trash: "files:trash",
  transfer: "files:transfer",
  duplicate: "files:duplicate",
  reveal: "files:reveal",
  upload: "files:upload",
  download: "files:download",
};

const files: DesktopFilesBridge = Object.freeze({
  list: (request: unknown) => ipcRenderer.invoke(channels.list, request),
  stat: (request: unknown) => ipcRenderer.invoke(channels.stat, request),
  readText: (request: unknown) => ipcRenderer.invoke(channels.readText, request),
  writeText: (request: unknown) => ipcRenderer.invoke(channels.writeText, request),
  mediaUrl: (request: unknown) => ipcRenderer.invoke(channels.mediaUrl, request),
  openWithSystem: (request: unknown) => ipcRenderer.invoke(channels.openWithSystem, request),
  create: (request: unknown) => ipcRenderer.invoke(channels.create, request),
  rename: (request: unknown) => ipcRenderer.invoke(channels.rename, request),
  trash: (request: unknown) => ipcRenderer.invoke(channels.trash, request),
  transfer: (request: unknown) => ipcRenderer.invoke(channels.transfer, request),
  duplicate: (request: unknown) => ipcRenderer.invoke(channels.duplicate, request),
  reveal: (request: unknown) => ipcRenderer.invoke(channels.reveal, request),
  upload: (request: unknown) => ipcRenderer.invoke(channels.upload, request),
  download: (request: unknown) => ipcRenderer.invoke(channels.download, request),
});

const terminalChannelNames: typeof terminalChannels = {
  port: "terminal:port",
  retry: "terminal:retry",
  quit: "terminal:quit",
};

const portMessage: typeof terminalPortMessage = "mos:terminal-port";

ipcRenderer.on(terminalChannelNames.port, (event, reply: unknown) => {
  const [port] = event.ports;
  const id = typeof reply === "object" && reply !== null ? Reflect.get(reply, "id") : null;
  if (!port || typeof id !== "string" || !/^[a-z0-9-]{8,64}$/.test(id)) return;
  window.postMessage({ type: portMessage, id }, window.location.origin, [port]);
});

const terminal: DesktopTerminalBridge = Object.freeze({
  requestPort: (id: string, role: PortRole) => ipcRenderer.send(terminalChannelNames.port, { id, role }),
  retry: () => ipcRenderer.send(terminalChannelNames.retry),
  quit: (endTerminals: boolean) => ipcRenderer.send(terminalChannelNames.quit, { endTerminals }),
});

const chatChannel: (typeof chatChannels)["port"] = "chat:port";
const chatMessage: typeof chatPortMessage = "mos:chat-port";

ipcRenderer.on(chatChannel, (event, reply: unknown) => {
  const [port] = event.ports;
  const id = typeof reply === "object" && reply !== null ? Reflect.get(reply, "id") : null;
  if (!port || typeof id !== "string" || !/^[a-z0-9-]{8,64}$/.test(id)) return;
  window.postMessage({ type: chatMessage, id }, window.location.origin, [port]);
});

const chat: DesktopChatBridge = Object.freeze({
  requestPort: (id: string) => ipcRenderer.send(chatChannel, { id }),
});

const photoChannel: typeof wallpaperPhotoChannel = "desktop:choose-wallpaper-photo";

const bridge: DesktopBridge & { readonly chat: DesktopChatBridge } = Object.freeze({
  platform: toPlatform(process.platform),
  chooseWallpaperPhoto: () => ipcRenderer.invoke(photoChannel),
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
  terminal,
  chat,
  computers: computersBridge,
});

contextBridge.exposeInMainWorld("matrixDesktop", bridge);
