import { contextBridge, ipcRenderer } from "electron";
import type { DesktopBridge, DesktopPlatform, ThemePreference } from "@mos/client/host";

const platforms: readonly DesktopPlatform[] = ["darwin", "win32", "linux"];

const toPlatform = (value: string): DesktopPlatform => platforms.find((platform) => platform === value) ?? "linux";

const versionPrefix = "--mos-app-version=";
const appVersion = process.argv.find((arg) => arg.startsWith(versionPrefix))?.slice(versionPrefix.length) ?? "";

const bridge: DesktopBridge = Object.freeze({
  platform: toPlatform(process.platform),
  appVersion,
  setThemeSource: (preference: ThemePreference) => ipcRenderer.send("theme:set", preference),
});

contextBridge.exposeInMainWorld("matrixDesktop", bridge);
