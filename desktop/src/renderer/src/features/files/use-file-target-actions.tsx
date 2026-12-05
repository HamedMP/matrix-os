import { useCallback, useEffect, useRef } from "react";
import { FilePathSchema } from "@matrix-os/contracts";
import { filePreviewContentUrl, filePreviewMetadataUrl, savePreviewBlob, type FileActionHandlers } from "@matrix-os/ui";
import { useConnection } from "../../stores/connection";
import { useFilesNavigation } from "../../stores/files-navigation";
import { FILES_WORKSPACE_TAB_SPEC, useTabs } from "../../stores/tabs";
import { useDesktopSurfaces } from "../../stores/desktop-surfaces";
import { openResourceInDesktopEditor } from "../editor/desktop-editor-store";
import type { InspectorFileTarget } from "../panels/InspectorFilesPanel";
import { useDesktopFileDownload } from "./use-file-download";
import { canOpenInEditor, fileTargetFullPath } from "./file-target-actions";

const MAX_FILE_DOWNLOAD_BYTES = 50 * 1024 * 1024;

export type FileTargetActionOptions = { openInSidebar?: () => void; moveToTrash?: () => void; allowDirectoryDownload?: boolean };

/** Right-click actions for a file or folder on the current computer, shared by the Chat sidebar tree, preview and messages. */
export function useFileTargetActions() {
  const api = useConnection((state) => state.api);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const download = useDesktopFileDownload();
  const mounted = useRef(false);
  const archiveController = useRef<AbortController | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; archiveController.current?.abort(); };
  }, [runtimeSlot, authGeneration]);
  const current = useCallback(() => {
    const value = useConnection.getState();
    return mounted.current && value.api === api && value.runtimeSlot === runtimeSlot && value.authGeneration === authGeneration;
  }, [api, runtimeSlot, authGeneration]);

  const actionsFor = (target: InspectorFileTarget, kind: "file" | "directory", options: FileTargetActionOptions = {}): FileActionHandlers => {
    const assertCurrent = () => { if (!current()) throw new Error("FilesUnavailable"); };
    const resource = (path: string) => target.kind === "home" ? { kind: "home" as const, path }
      : { kind: "project" as const, projectId: target.projectId, path, ...(target.worktreeId ? { worktreeId: target.worktreeId } : {}) };
    const read = async (path: string, maxBytes: number, signal: AbortSignal) => {
      assertCurrent();
      if (!api) throw new Error("FilesUnavailable");
      const blob = await api.forRuntime(runtimeSlot).getBlob(filePreviewContentUrl(resource(path), { download: true }), { maxBytes, signal });
      assertCurrent();
      return new Uint8Array(await blob.arrayBuffer());
    };
    const name = target.path.split("/").at(-1) ?? target.path;
    return {
      onOpenInSidebar: options.openInSidebar,
      onOpenInEditor: kind === "file" && canOpenInEditor(target.path) ? async () => {
        assertCurrent();
        if (!await openResourceInDesktopEditor(resource(target.path), current)) throw new Error("EditorUnavailable");
      } : undefined,
      onOpenInFiles: () => {
        assertCurrent();
        if (target.kind === "project") {
          useFilesNavigation.getState().navigateProject({ kind: "project", projectId: target.projectId, worktreeId: target.worktreeId, path: target.path }, kind === "directory");
        } else useFilesNavigation.getState().navigate(kind === "directory" ? target.path : target.path.split("/").slice(0, -1).join("/"));
        const id = useTabs.getState().openTab(FILES_WORKSPACE_TAB_SPEC);
        useDesktopSurfaces.getState().activateSurface(id);
      },
      onCopyFullPath: target.kind === "home" || !target.worktreeId ? async () => {
        assertCurrent();
        let root: string | undefined;
        if (target.kind === "project") {
          if (!api) throw new Error("FilesUnavailable");
          const response = await api.forRuntime(runtimeSlot).get<{ path: unknown }>(`/api/projects/${encodeURIComponent(target.projectId)}/files-location`);
          assertCurrent();
          root = FilePathSchema.parse(response.path);
        }
        const fullPath = fileTargetFullPath(target, root);
        if (!fullPath) throw new Error("PathUnavailable");
        await navigator.clipboard.writeText(fullPath);
      } : undefined,
      onCopyPath: async () => { assertCurrent(); await navigator.clipboard.writeText(target.path); },
      onDownload: kind === "directory" && !options.allowDirectoryDownload ? undefined : async () => {
        assertCurrent();
        if (kind === "file" && target.kind === "home") { download.download(target.path); return; }
        if (archiveController.current) throw new Error("DownloadBusy");
        const controller = new AbortController();
        archiveController.current = controller;
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
        try {
          if (kind === "directory") {
            const { createDirectoryArchive, parseArchiveListing } = await import("./directory-download");
            const archive = await createDirectoryArchive(target.path, {
              list: async (path, listSignal) => {
                assertCurrent();
                if (!api) throw new Error("FilesUnavailable");
                const url = filePreviewMetadataUrl(resource(path)).replace("/metadata?", "/directory?");
                const response = await api.forRuntime(runtimeSlot).get<unknown>(url, { signal: listSignal });
                assertCurrent();
                return parseArchiveListing(response);
              }, read,
            }, signal);
            assertCurrent(); signal.throwIfAborted();
            savePreviewBlob(new Blob([new Uint8Array(archive.bytes)], { type: "application/zip" }), archive.name);
          } else {
            const bytes = await read(target.path, MAX_FILE_DOWNLOAD_BYTES, signal);
            assertCurrent(); signal.throwIfAborted();
            savePreviewBlob(new Blob([new Uint8Array(bytes)]), name);
          }
        } finally { if (archiveController.current === controller) archiveController.current = null; }
      },
      onMoveToTrash: options.moveToTrash,
    };
  };
  return { actionsFor, download };
}
