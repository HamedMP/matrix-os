import { extensionOf } from "@mos/contracts";

const everywhere = new Set([
  "app",
  "appimage",
  "bat",
  "cmd",
  "com",
  "command",
  "desktop",
  "exe",
  "jar",
  "lnk",
  "msi",
  "pkg",
  "ps1",
  "scr",
  "sh",
  "terminal",
  "tool",
  "url",
  "webloc",
  "workflow",
]);

const onWindows = new Set(["cpl", "hta", "js", "jse", "msc", "pif", "reg", "vb", "vbe", "vbs", "ws", "wsf"]);

export const isLaunchable = (name: string, mode: number, isFile: boolean, platform: NodeJS.Platform) => {
  const extension = extensionOf(name);
  if (everywhere.has(extension)) return true;
  if (platform === "win32") return onWindows.has(extension);
  return isFile && (mode & 0o111) !== 0;
};
