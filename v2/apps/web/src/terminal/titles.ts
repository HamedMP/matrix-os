import type { Pane } from "./store";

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
