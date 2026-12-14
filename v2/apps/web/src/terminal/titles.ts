import type { Pane, Workspace } from "./store";

const shellPrompt = /^[^@\s]+@[^:\s]+:\s*(.+)$/;

const home = (path: string) => path.replace(/^\/(?:Users|home)\/[^/]+/, "~");

const promptPath = (pane: Pane) => shellPrompt.exec(pane.title.trim())?.[1];

export const paneTitle = (pane: Pane | undefined) => {
  if (!pane) return "Terminal";
  const path = promptPath(pane);
  if (path === undefined) return pane.title.trim() || "Terminal";
  return path === "~" ? "~" : (path.split("/").findLast(Boolean) ?? path);
};

export const paneDetail = (pane: Pane) => {
  if (pane.cwd) return home(pane.cwd);
  const path = promptPath(pane);
  return path && path !== "~" ? home(path) : undefined;
};

export const selectedTerminalTitle = (workspace: Workspace | undefined) => {
  const tab = workspace?.tabs.find((entry) => entry.id === workspace.selected);
  return tab && workspace ? paneTitle(workspace.panes[tab.focused]) : undefined;
};
