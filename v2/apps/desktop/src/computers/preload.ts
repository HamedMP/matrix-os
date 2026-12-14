import { ipcRenderer } from "electron";
import type { computersChannels, DesktopComputersBridge } from "@mos/client/host";

const channels: typeof computersChannels = {
  hosts: "computers:hosts",
  list: "computers:list",
  join: "computers:join",
  update: "computers:update",
  remove: "computers:remove",
  progress: "computers:progress",
  port: "computers:port",
  retry: "computers:retry",
};

export const computersBridge: DesktopComputersBridge = Object.freeze({
  hosts: () => ipcRenderer.invoke(channels.hosts),
  list: () => ipcRenderer.invoke(channels.list),
  join: (request: unknown) => ipcRenderer.invoke(channels.join, request),
  update: (request: unknown) => ipcRenderer.invoke(channels.update, request),
  remove: (request: unknown) => ipcRenderer.invoke(channels.remove, request),
  onProgress: (listener: (progress: unknown) => void) => {
    const forward = (_event: Electron.IpcRendererEvent, progress: unknown) => listener(progress);
    ipcRenderer.on(channels.progress, forward);
    return () => ipcRenderer.removeListener(channels.progress, forward);
  },
  requestPort: (id: string, role: "control" | "attach" | "computers", computerId: string | null) =>
    ipcRenderer.send(channels.port, { id, role, computerId }),
  retry: (computerId: string) => ipcRenderer.send(channels.retry, { computerId }),
});
