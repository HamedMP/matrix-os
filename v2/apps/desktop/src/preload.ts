import { contextBridge } from "electron";
import type { DesktopBridge, DesktopPlatform } from "../../../packages/client/src/host.ts";

const platforms: readonly DesktopPlatform[] = ["darwin", "win32", "linux"];

const toPlatform = (value: string): DesktopPlatform => platforms.find((platform) => platform === value) ?? "linux";

const versionPrefix = "--mos-app-version=";
const appVersion = process.argv.find((arg) => arg.startsWith(versionPrefix))?.slice(versionPrefix.length) ?? "";

const bridge: DesktopBridge = Object.freeze({
  platform: toPlatform(process.platform),
  appVersion,
});

contextBridge.exposeInMainWorld("matrixDesktop", bridge);
