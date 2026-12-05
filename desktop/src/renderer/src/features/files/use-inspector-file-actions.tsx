import type { ReactElement } from "react";
import { FilePreviewActions } from "@matrix-os/ui";
import { canMoveFileToTrash } from "./FileTrashControls";
import { useFileTargetActions } from "./use-file-target-actions";
import type { WorkFilesScope } from "../work/work-files-scope";
import type { InspectorFileTarget } from "../panels/InspectorFilesPanel";
import type { InspectorTreeEntry } from "../panels/ExpandableFileTree";
import { DESKTOP_Z_INDEX } from "../../design/layering";

export function useInspectorFileActions(
  scope: Exclude<WorkFilesScope, { kind: "unavailable" }>,
  requestMoveToTrash?: (path: string, type: InspectorTreeEntry["kind"]) => void,
) {
  const { actionsFor, download } = useFileTargetActions();
  const renderEntry = (entry: InspectorTreeEntry, button: ReactElement) => {
    const label = entry.path.split("/").at(-1)!;
    const target: InspectorFileTarget = scope.kind === "home" ? { kind: "home", path: entry.path, label }
      : { kind: "project", projectId: scope.projectId, path: entry.path, label, ...(scope.worktreeId ? { worktreeId: scope.worktreeId } : {}) };
    const moveToTrash = scope.kind === "home" && requestMoveToTrash && canMoveFileToTrash(entry.path)
      ? () => requestMoveToTrash(entry.path, entry.kind) : undefined;
    return <FilePreviewActions name={label} pending={download.pending} zIndex={DESKTOP_Z_INDEX.popover}
      {...actionsFor(target, entry.kind, { moveToTrash, allowDirectoryDownload: true })}>
      {button}
    </FilePreviewActions>;
  };
  return { renderEntry, download };
}
