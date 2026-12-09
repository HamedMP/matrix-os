import { useWorkspace } from "@/platform/workspace";
import { baseName } from "./model";

/**
 * Opening other surfaces from Files, Browser and Office. Tabs carry serializable params only.
 * `terminal` reads `params.cwd` and `chat` reads `params.attach` (home-relative paths): the
 * contract these features ask of the Terminals and Chat owners.
 */
const open = (tab: Parameters<ReturnType<typeof useWorkspace.getState>["openTab"]>[0]) => useWorkspace.getState().openTab(tab);

export function openFilesTab(computer: string, location = "folder:"): string {
  return open({ kind: "files", title: "Files", computer, params: { location } });
}

export function openTerminalIn(computer: string, cwd: string): string {
  return open({ kind: "terminal", title: cwd ? baseName(cwd) : "Terminal", computer, params: { cwd } });
}

export function openChatAbout(computer: string, path: string): string {
  return open({ kind: "chat", title: `About ${baseName(path)}`, computer, params: { attach: path } });
}

export function openBrowserTab(computer: string, url = "", title = "New tab"): string {
  return open({ kind: "browser", title, computer, params: { url } });
}

/** Docs / Sheets home, or one of their files; Calendar / Mail as the app. */
export function openAppTab(app: "docs" | "sheets" | "calendar" | "mail", computer: string, path?: string): string {
  const title = path ? baseName(path) : app[0]!.toUpperCase() + app.slice(1);
  if (!path && (app === "docs" || app === "sheets")) return open({ id: `office-home-${app}-${computer}`, kind: "office-home", title, computer, params: { app } });
  return open({ kind: "app", title, computer, params: { app, ...(path ? { path } : {}) } });
}
