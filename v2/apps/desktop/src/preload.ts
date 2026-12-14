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
import type { PortRole, terminalPortMessage } from "@mos/contracts";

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

const bridge: DesktopBridge & { readonly chat: DesktopChatBridge } = Object.freeze({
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
  terminal,
  chat,
});

contextBridge.exposeInMainWorld("matrixDesktop", bridge);
