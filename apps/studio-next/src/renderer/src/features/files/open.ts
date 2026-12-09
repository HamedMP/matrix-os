import { useWorkspace } from "@/platform/workspace";
import { baseName } from "./model";

/**
 * Opening other surfaces from Files, Browser and Office. Tabs carry serializable params only.
 * `terminal` reads `params.cwd` and `chat` reads `params.attach` / `params.draft`
 * (home-relative paths, prompt text): the contract these features ask of the Terminals and Chat owners.
 */
const open = (tab: Parameters<ReturnType<typeof useWorkspace.getState>["openTab"]>[0]) => useWorkspace.getState().openTab(tab);

export type EmbeddedApp = "docs" | "sheets" | "calendar" | "mail";

export function openFilesTab(computer: string, location = "folder:", id?: string): string {
  return open({ ...(id ? { id } : {}), kind: "files", title: "Files", computer, params: { location } });
}

export function openTerminalIn(computer: string, cwd: string): string {
  return open({ kind: "terminal", title: cwd ? baseName(cwd) : "Terminal", computer, params: { cwd } });
}

export function openChatAbout(computer: string, path: string): string {
  return open({ kind: "chat", title: `About ${baseName(path) || path}`, computer, params: { attach: path } });
}

export function openChatDraft(computer: string, draft: string): string {
  return open({ kind: "chat", title: "New chat", computer, params: { draft: draft.slice(0, 2000) } });
}

export function openBrowserTab(computer: string, url = "", title = "New tab", id?: string): string {
  return open({ ...(id ? { id } : {}), kind: "browser", title, computer, params: { url } });
}

/** Docs / Sheets home (one per computer), or the embedded app on a file, a new file, Calendar or Mail. */
export function openAppTab(app: EmbeddedApp, computer: string, path?: string, template?: string): string {
  if (!path && !template && (app === "docs" || app === "sheets")) {
    return open({ id: `office-home-${app}-${computer}`, kind: "office-home", title: app === "docs" ? "Docs" : "Sheets", computer, params: { app } });
  }
  const title = path ? baseName(path) : template ? `New ${app === "docs" ? "document" : "workbook"}` : app[0]!.toUpperCase() + app.slice(1);
  return open({ kind: "app", title, computer, params: { app, ...(path ? { path } : {}), ...(template ? { template } : {}) } });
}
