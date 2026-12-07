import { createContext } from "react";
import type { FileResourceRef } from "@matrix-os/contracts";
import type { FileActionHandlers } from "@matrix-os/ui";

const MATRIX_HOME = "/home/matrix/home";

type FileTarget = Exclude<FileResourceRef, { kind: "artifact" }>;
export type WebChatFileActionHandlers = FileActionHandlers & { name: string };

/** Right-click actions for files in the web Chat: message chips hold raw paths, tree rows and previews hold resources. */
export type WebChatFileActions = {
  forMessagePath(rawPath: string, kind: "file" | "directory"): WebChatFileActionHandlers | null;
  forResource(resource: FileTarget, kind: "file" | "directory"): WebChatFileActionHandlers | null;
};

export const ChatFileActionsContext = createContext<WebChatFileActions | null>(null);

export type WebChatFileActionDeps = {
  copy(text: string): Promise<void>;
  /** Home-relative root of a project's files. */
  projectRoot(projectId: string): Promise<string>;
  /** Opens the Files app at a home-relative folder; absent when this surface has no Files navigation. */
  openFilesAt?(homePath: string): void;
  download(resource: FileTarget): Promise<void>;
};

function parentOf(path: string): string {
  return path.split("/").slice(0, -1).join("/");
}

export function webChatFileActions(
  deps: WebChatFileActionDeps,
  resource: FileTarget,
  kind: "file" | "directory",
  openInSidebar?: () => void,
): WebChatFileActionHandlers {
  const worktree = resource.kind === "project" && Boolean(resource.worktreeId);
  const homePath = async () => resource.kind === "home" ? resource.path : `${await deps.projectRoot(resource.projectId)}/${resource.path}`;
  const openFilesAt = deps.openFilesAt;
  return {
    name: resource.path.split("/").filter(Boolean).at(-1) ?? resource.path,
    onOpenInSidebar: openInSidebar,
    onOpenInFiles: openFilesAt && !worktree ? async () => {
      const path = await homePath();
      openFilesAt(kind === "directory" ? path : parentOf(path));
    } : undefined,
    onCopyFullPath: worktree ? undefined : async () => deps.copy(`${MATRIX_HOME}/${await homePath()}`),
    onCopyPath: () => deps.copy(resource.path),
    onDownload: kind === "file" ? () => deps.download(resource) : undefined,
  };
}
