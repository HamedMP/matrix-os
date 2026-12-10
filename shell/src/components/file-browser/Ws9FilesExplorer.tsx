"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { FilesExplorer, createFilesViewPreferences, createGatewayFilesProvider, setFilesListingScope, useFilesRequest, type FilesComputer } from "@matrix-os/ui/files-explorer";
import { canOpenWithDefaultApp } from "@matrix-os/contracts/office-open-with";
import { usePreviewWindow } from "@/hooks/usePreviewWindow";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useSocket } from "@/hooks/useSocket";
import { useFileBrowser } from "@/hooks/useFileBrowser";
import { isBinaryOfficeFile, openFileWithDefaultApp, openWithFailureMessage } from "@/lib/office-open-with";
import { ShellNotificationPortal } from "../ShellNotificationPortal";
import { ShellNotificationCard } from "../ShellNotificationCard";

/**
 * Web Desktop / Web Canvas mount of the shared WS-9 `FilesExplorer` (spec 2787
 * F-1), shown when `studio_v2_ws9` is on. Until WS-3's computers store lands
 * this computer is the only one listed; its status follows the gateway socket.
 */
const VIEW_PREFERENCES_KEY = "matrix.ws9.files.views.v1";
const viewPreferences = createFilesViewPreferences({
  load() {
    try {
      const raw = typeof window === "undefined" ? null : window.localStorage.getItem(VIEW_PREFERENCES_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (error: unknown) {
      console.warn("[files] Saved views unreadable:", error instanceof Error ? error.name : "UnknownError");
      return null;
    }
  },
  save(entries) {
    try {
      window.localStorage.setItem(VIEW_PREFERENCES_KEY, JSON.stringify(entries));
    } catch (error: unknown) {
      console.warn("[files] Views not saved:", error instanceof Error ? error.name : "UnknownError");
    }
  },
});

// swarm-stub: useStudioComputers() + clientFor(computerId) from WS-3.
const MAIN_COMPUTER_ID = "computer:main";

export function Ws9FilesExplorer({ gatewayUrl, identity, mobile, windowId, active, transfersDisabled = false }: { gatewayUrl: string; identity: string; mobile: boolean; windowId?: string; active?: boolean; transfersDisabled?: boolean }) {
  // Cached offline listings belong to this account only (idempotent; must run before the explorer reads the cache).
  setFilesListingScope(`web:${identity}`);
  const { connected } = useSocket();
  const provider = useMemo(() => createGatewayFilesProvider(gatewayUrl), [gatewayUrl]);
  const computers = useMemo<FilesComputer[]>(() => [{
    id: MAIN_COMPUTER_ID,
    name: "Main computer",
    kind: "cloud",
    status: connected ? "online" : "offline",
    provider,
  }], [connected, provider]);
  const openFileTab = usePreviewWindow((state) => state.openFile);

  // "Open in Files" and project-folder requests go to the foreground Files window, as before.
  const focusedWindowId = useWindowManager((state) => state.focusedWindowId);
  const foreground = active ?? (focusedWindowId === windowId);
  const pendingView = useFileBrowser((state) => state.pendingView);
  const pendingFolder = useFileBrowser((state) => state.pendingFolder);
  // The request is read during render; the effect below only clears it from the store.
  const wanted = foreground && pendingView === "files" && (!pendingFolder || pendingFolder.identity === identity);
  const request = useMemo(
    () => wanted ? { location: { computerId: MAIN_COMPUTER_ID, path: pendingFolder?.path ?? "" } } : null,
    [pendingFolder, wanted],
  );
  useEffect(() => {
    if (wanted) useFileBrowser.getState().consumeViewRequest("files", pendingFolder);
  }, [pendingFolder, wanted]);
  // Studio's one-shot Files requests (New folder, open a folder), for the foreground window. Web serves one
  // Matrix computer, whatever id Studio names it; another computer's request stays as is (Files says so).
  const slotRequest = useFilesRequest(foreground);
  const newFolder = useMemo(
    () => slotRequest?.location.computerId.startsWith("computer:")
      ? { ...slotRequest, location: { ...slotRequest.location, computerId: MAIN_COMPUTER_ID } }
      : slotRequest,
    [slotRequest],
  );
  const [notice, setNotice] = useState<string | null>(null);

  const openInPreview = useCallback((path: string) => {
    openFileTab(path, { authority: identity });
    const { windows, restoreAndFocusWindow, openWindow } = useWindowManager.getState();
    const preview = windows.find((window) => window.path === "__preview-window__");
    if (preview) restoreAndFocusWindow(preview.id);
    else openWindow("Preview", "__preview-window__", 0);
  }, [identity, openFileTab]);

  const openFile = useCallback((_computer: FilesComputer, path: string, entry: { size?: number }) => {
    if (mobile || !canOpenWithDefaultApp(path, entry.size)) { openInPreview(path); return; }
    void openFileWithDefaultApp(path, { gatewayUrl }).then((result) => {
      if (result.status === "opened") return;
      if (result.status === "no-default-app") { openInPreview(path); return; }
      const previewed = !isBinaryOfficeFile(path);
      if (previewed) openInPreview(path);
      setNotice(openWithFailureMessage(result.app, path, previewed));
    });
  }, [gatewayUrl, mobile, openInPreview]);

  return (
    <div className="ph-no-capture h-full w-full" data-ws9-files>
      <FilesExplorer computers={computers} request={newFolder ?? request} transfersDisabled={transfersDisabled} onOpenFile={openFile} viewPreferences={viewPreferences} />
      {notice ? (
        <ShellNotificationPortal>
          <ShellNotificationCard className="flex items-center gap-3 rounded-lg border border-destructive/20 bg-destructive/10 px-4 py-2 text-xs text-destructive shadow-lg backdrop-blur-md">
            <span role="alert">{notice}</span>
            <button type="button" className="ml-auto rounded px-2 py-1 hover:bg-destructive/10" onClick={() => setNotice(null)}>Dismiss</button>
          </ShellNotificationCard>
        </ShellNotificationPortal>
      ) : null}
    </div>
  );
}
