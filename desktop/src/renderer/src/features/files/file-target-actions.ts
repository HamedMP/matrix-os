import { classifyFilePreview } from "@matrix-os/contracts";
import type { InspectorFileTarget } from "../panels/InspectorFilesPanel";

const MATRIX_HOME = "/home/matrix/home";
const NON_EDITABLE_KINDS = new Set(["image", "pdf", "audio", "video"]);

/** Absolute path on the Matrix computer, or null when the root is unknown (worktrees, unresolved projects). */
export function fileTargetFullPath(target: InspectorFileTarget, projectRoot?: string | null): string | null {
  if (target.kind === "home") return `${MATRIX_HOME}/${target.path}`;
  if (target.worktreeId || !projectRoot) return null;
  return `${MATRIX_HOME}/${projectRoot}/${target.path}`;
}

/** Binary media never opens in the text Editor; dotfiles and extensionless files do. */
export function canOpenInEditor(path: string): boolean {
  const name = path.split("/").at(-1) ?? path;
  return !NON_EDITABLE_KINDS.has(classifyFilePreview({ name }));
}
