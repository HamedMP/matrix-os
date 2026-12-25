import { createContext, use } from "react";

import type { ItemMenuAction } from "@/components/chat-menu-actions";
import type { HomeFile } from "@/lib/queries/use-file-changes";

/** What a screen that shows one file does once it has changed. */
export interface AfterFileChange {
  onRenamed?: (path: string) => void;
  onTrashed?: () => void;
}

export type FileMenuFor = (file: HomeFile, after?: AfterFileChange) => ItemMenuAction[];

/** Outside the Files screens nothing can be changed. */
export const FileMenuContext = createContext<FileMenuFor>(() => []);

/** Gives what a person can do with a file or folder in their home. Nothing for what the computer keeps for itself. */
export function useFileMenu(): FileMenuFor {
  return use(FileMenuContext);
}
