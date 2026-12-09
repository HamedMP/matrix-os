import { contextBridge, ipcRenderer } from "electron";
import type { StudioHostBridge } from "../shared/host";

const bridge: StudioHostBridge = {
  kind: "electron",
  platform: process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : "linux",
  bearer: () => ipcRenderer.invoke("studio:bearer") as Promise<string>,
  window: (action) => { void ipcRenderer.invoke("studio:window", action); },
};

contextBridge.exposeInMainWorld("studioHost", bridge);
