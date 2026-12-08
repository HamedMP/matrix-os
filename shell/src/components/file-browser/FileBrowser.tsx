"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useWs9Flags } from "@matrix-os/ui/desktop";
import { Ws9FilesExplorer } from "./Ws9FilesExplorer";
import { useOrganizationDriveFallback } from "./use-organization-drive-fallback";
import { useFileBrowser } from "@/hooks/useFileBrowser";
import { usePreviewWindow } from "@/hooks/usePreviewWindow";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useFileWatcher } from "@/hooks/useFileWatcher";
import { useThemeStyle } from "../window/useThemeStyle";
import { FileBrowserToolbar } from "./FileBrowserToolbar";
import { FileCreationMenu } from "./FileCreationMenu";
import { FileBrowserSidebar } from "./FileBrowserSidebar";
import { FileBrowserContent } from "./FileBrowserContent";
import { PreviewPanel } from "./PreviewPanel";
import { SearchResults } from "./SearchResults";
import { TrashView } from "./TrashView";
import { StatusBar } from "./StatusBar";
import { FileContextMenu } from "./FileContextMenu";
import { QuickLook } from "./QuickLook";
import { FileDownloadProvider } from "./FileDownloadProvider";
import { XpExplorer } from "./XpExplorer";
import { useOrganizationDriveNavigation } from "@/stores/organization-drive-navigation";
import { OrganizationDrivesView } from "./OrganizationDrivesView";
import { useWebEditor } from "@/components/editor/web-editor-store";
import { ShellFileAuthority } from "./ShellFileAuthority";
import { FileResourceSharing } from "./FileResourceSharing";
import { useCollaborationOrganization } from "@/lib/collaboration-organization-state";
import { endMatrixFileDrag, startMatrixFileDrag } from "@/lib/matrix-file-drag";
import { canOpenWithDefaultApp } from "@matrix-os/contracts/office-open-with";
import { isBinaryOfficeFile, openFileWithDefaultApp, openWithFailureMessage } from "@/lib/office-open-with";
import { ShellNotificationPortal } from "../ShellNotificationPortal";
import { ShellNotificationCard } from "../ShellNotificationCard";

interface FileBrowserProps {
  windowId: string;
  mobile?: boolean;
  active?: boolean;
  onOpenApp?: (name: string, path: string) => void;
}

export function FileBrowser(props: FileBrowserProps) {
  return <ShellFileAuthority>{(identity, gatewayUrl) => <FileBrowserGate key={identity} {...props} identity={identity} gatewayUrl={gatewayUrl} />}</ShellFileAuthority>;
}

/** WS-9: the shared multi-computer explorer replaces this one while `studio_v2_ws9` is on. */
function FileBrowserGate(props: FileBrowserProps & { identity: string; gatewayUrl: string }) {
  const loadFlags = useCallback(async () => {
    const response = await fetch(`${props.gatewayUrl}/api/ws9/flags`, { cache: "no-store", signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error(`ws9 flags ${response.status}`);
    return response.json() as Promise<unknown>;
  }, [props.gatewayUrl]);
  const flags = useWs9Flags(props.gatewayUrl, loadFlags);
  const drives = useOrganizationDriveFallback(props.identity);
  const { status: organizationStatus } = useCollaborationOrganization();
  // Today's explorer stays until the (cached, fail-closed) flag answer says otherwise, and for Organization Drives.
  // Web Mobile keeps it too: the shared explorer has no phone layout yet (spec 2787 records this).
  if (flags?.studio_v2_ws9 && !props.mobile && !drives.showingDrives) {
    return (
      <Ws9FilesExplorer
        gatewayUrl={props.gatewayUrl} identity={props.identity} mobile={false} windowId={props.windowId} active={props.active}
        transfersDisabled={flags.ws9_file_transfer_kill === true}
        onOpenOrganizationDrives={organizationStatus !== "none" ? drives.openDrives : undefined}
      />
    );
  }
  return <FileBrowserForAuthority {...props} openDrives={drives.fromSidebar} />;
}

// react-doctor-disable-next-line react-doctor/no-high-complexity-react-function -- The browser coordinates keyboard shortcuts, trash, search and organization drives.
function FileBrowserForAuthority({ windowId, mobile = false, active, onOpenApp, identity, gatewayUrl, openDrives = false }: FileBrowserProps & { identity: string; gatewayUrl: string; openDrives?: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const initialized = useRef(false);
  const [showingTrash, setShowingTrash] = useState(false);
  // Opened from WS-9's "Organization drives" entry: start on the drives.
  const [showingOrganizationDrives, setShowingOrganizationDrives] = useState(openDrives);
  const { status: organizationStatus } = useCollaborationOrganization();
  const organizationDrivesAvailable = organizationStatus !== "none";
  const organizationDrivesVisible = showingOrganizationDrives && organizationDrivesAvailable;
  const driveRequest = useOrganizationDriveNavigation(state => state.request);
  const [openedDriveRequest, setOpenedDriveRequest] = useState<typeof driveRequest>(null);
  const activeDriveRequest = openedDriveRequest?.identity === identity ? openedDriveRequest : null;
  // On an identity switch only: on mount the view is already fresh (and may open on the drives).
  const driveIdentity = useRef(identity);
  useEffect(() => {
    if (driveIdentity.current === identity) return;
    driveIdentity.current = identity;
    // The drive view belongs to the previous account, session or gateway.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpenedDriveRequest(null); setShowingOrganizationDrives(false);
  }, [identity]);
  useEffect(() => {
    if (!driveRequest) return;
    useOrganizationDriveNavigation.getState().consume(driveRequest);
    if (driveRequest.identity !== identity || !organizationDrivesAvailable) return;
    // Keep the external drive selection visible after consuming its one-shot request.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpenedDriveRequest(driveRequest); setShowingOrganizationDrives(true);
  }, [driveRequest, identity, organizationDrivesAvailable]);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);

  const currentPath = useFileBrowser((s) => s.currentPath);
  const loading = useFileBrowser((s) => s.loading);
  const navigate = useFileBrowser((s) => s.navigate);
  const goBack = useFileBrowser((s) => s.goBack);
  const goForward = useFileBrowser((s) => s.goForward);
  const refresh = useFileBrowser((s) => s.refresh);
  const selectedPaths = useFileBrowser((s) => s.selectedPaths);
  const entries = useFileBrowser((s) => s.entries);
  const fileError = useFileBrowser((s) => s.error);
  const select = useFileBrowser((s) => s.select);
  const selectAll = useFileBrowser((s) => s.selectAll);
  const copy = useFileBrowser((s) => s.copy);
  const cut = useFileBrowser((s) => s.cut);
  const paste = useFileBrowser((s) => s.paste);
  const deleteFiles = useFileBrowser((s) => s.deleteFiles);
  const duplicate = useFileBrowser((s) => s.duplicate);
  const createFolder = useFileBrowser((s) => s.createFolder);
  const quickLookPath = useFileBrowser((s) => s.quickLookPath);
  const setQuickLookPath = useFileBrowser((s) => s.setQuickLookPath);
  const togglePreviewPanel = useFileBrowser((s) => s.togglePreviewPanel);
  const pendingView = useFileBrowser((s) => s.pendingView);
  const pendingFolder = useFileBrowser((s) => s.pendingFolder);
  const consumeViewRequest = useFileBrowser((s) => s.consumeViewRequest);
  const searchResults = useFileBrowser((s) => s.searchResults);
  const openFileTab = usePreviewWindow((s) => s.openFile);
  const themeStyle = useThemeStyle();
  // Windows XP gets a faithful Explorer layout; every other design style
  // (flat/neumorphic/macos-glass/win11) keeps the classic chrome below.
  const isXpExplorer = themeStyle === "winxp" && !mobile;

  const openInEditor = !mobile && onOpenApp ? (path: string) => {
    const editor = useWebEditor.getState();
    if (editor.scope?.identity !== identity) return;
    void editor.openFile(path, identity);
    onOpenApp("Editor", "__editor__");
  } : undefined;
  const [openWithNotice, setOpenWithNotice] = useState<string | null>(null);
  const openInPreview = (path: string, options?: Omit<Parameters<typeof openFileTab>[1], "authority">) => {
    openFileTab(path, { ...options, authority: identity });
    const { windows, restoreAndFocusWindow, openWindow } = useWindowManager.getState();
    const preview = windows.find((window) => window.path === "__preview-window__");
    if (preview) restoreAndFocusWindow(preview.id);
    else openWindow("Preview", "__preview-window__", 0);
  };
  // Size from the current listing, when the file is in it; unknown otherwise.
  const listedSize = (path: string): number | undefined => {
    const slash = path.lastIndexOf("/");
    if ((slash < 0 ? "" : path.slice(0, slash)) !== currentPath) return undefined;
    const name = path.slice(slash + 1);
    return entries.find((entry) => entry.type === "file" && entry.name === name)?.size;
  };
  // Files with a default app open there when the app can read them (not a
  // protected subtree, within the app read cap); an explicit preview mode and
  // every other file keep Preview. Mobile keeps Preview for every file: it
  // shows its own foreground stack, not desktop windows, and does not ship
  // the default apps.
  const openFile = (path: string, options?: Omit<Parameters<typeof openFileTab>[1], "authority">) => {
    if (mobile || options?.mode || !canOpenWithDefaultApp(path, listedSize(path))) { openInPreview(path, options); return; }
    void openFileWithDefaultApp(path, { gatewayUrl }).then((result) => {
      if (result.status === "opened") return;
      if (result.status === "no-default-app") { openInPreview(path, options); return; }
      // A binary document shown as text is unreadable, so only text tables fall back to Preview.
      const previewed = !isBinaryOfficeFile(path);
      if (previewed) openInPreview(path, options);
      setOpenWithNotice(openWithFailureMessage(result.app, path, previewed));
    });
  };

  // Handle project-folder and XP icon requests in the foreground Files view.
  // A cold launch opens Home unless it is already opening a project folder.
  const focusedWindowId = useWindowManager((s) => s.focusedWindowId);
  const foreground = active ?? (focusedWindowId === windowId);
  useEffect(() => {
    const requestedFolder = foreground && pendingView === "files" && pendingFolder?.identity === identity
      ? pendingFolder.path
      : undefined;
    if (!initialized.current) {
      initialized.current = true;
      if (requestedFolder === undefined) navigate("");
    }
    if (!foreground || !pendingView || !consumeViewRequest(pendingView, pendingFolder)) return;
    if (pendingFolder && requestedFolder === undefined) return;
    if (requestedFolder !== undefined) {
      // A one-shot folder request returns Files from the organization drive view to the personal filesystem.
      // react-doctor-disable-next-line react-hooks-js/set-state-in-effect, react-doctor/no-adjust-state-on-prop-change -- the consumed external command closes the drive view; the user's drive selection remains independent UI state
      setShowingOrganizationDrives(false); // eslint-disable-line react-hooks/set-state-in-effect
      navigate(requestedFolder);
    }
    // react-doctor-disable-next-line react-hooks-js/set-state-in-effect -- reconcile local view with the consumed external request
    setShowingTrash(pendingView === "trash");
  }, [foreground, identity, pendingFolder, pendingView, consumeViewRequest, navigate]);

  // File watcher integration
  const onFileChange = (path: string, _event: "add" | "change" | "unlink") => {
    const parentDir = path.includes("/")
      ? path.slice(0, path.lastIndexOf("/"))
      : "";
    if (parentDir === currentPath || path.startsWith(currentPath + "/")) {
      refresh();
    }
  };

  useFileWatcher(onFileChange);

  const handleKeyDown = (e: React.KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      const shift = e.shiftKey;

      // Quick Look shortcuts
      if (quickLookPath) {
        if (e.key === " " || e.key === "Escape") {
          e.preventDefault();
          setQuickLookPath(null);
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          const fullPath = currentPath
            ? `${currentPath}/${quickLookPath}`
            : quickLookPath;
          openFile(fullPath);
          setQuickLookPath(null);
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const idx = entries.findIndex((en) => en.name === quickLookPath);
          const next =
            e.key === "ArrowDown"
              ? entries[idx + 1]
              : entries[idx - 1];
          if (next) {
            setQuickLookPath(next.name);
            select(next.name);
          }
          return;
        }
      }

      // Space for Quick Look
      if (e.key === " " && selectedPaths.size === 1 && !renamingPath) {
        e.preventDefault();
        setQuickLookPath(Array.from(selectedPaths)[0]);
        return;
      }

      // Navigation
      if (meta && e.key === "[") {
        e.preventDefault();
        goBack();
        return;
      }
      if (meta && e.key === "]") {
        e.preventDefault();
        goForward();
        return;
      }
      if (meta && e.key === "ArrowUp") {
        e.preventDefault();
        const parentPath = currentPath.includes("/")
          ? currentPath.slice(0, currentPath.lastIndexOf("/"))
          : "";
        if (currentPath) navigate(parentPath);
        return;
      }
      if (meta && e.key === "ArrowDown") {
        e.preventDefault();
        if (selectedPaths.size === 1) {
          const name = Array.from(selectedPaths)[0];
          const entry = entries.find((en) => en.name === name);
          if (entry?.type === "directory") {
            navigate(currentPath ? `${currentPath}/${name}` : name);
          } else if (entry) {
            openFile(currentPath ? `${currentPath}/${name}` : name);
          }
        }
        return;
      }

      // Arrow keys for selection
      if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !meta && !renamingPath) {
        e.preventDefault();
        const lastSelected = selectedPaths.size > 0
          ? Array.from(selectedPaths).pop()!
          : null;
        const idx = lastSelected
          ? entries.findIndex((en) => en.name === lastSelected)
          : -1;
        const next = e.key === "ArrowDown"
          ? entries[idx + 1]
          : entries[Math.max(0, idx - 1)];
        if (next) select(next.name);
        return;
      }

      // Clipboard
      if (meta && e.key === "c") {
        e.preventDefault();
        const paths = Array.from(selectedPaths).map((n) =>
          currentPath ? `${currentPath}/${n}` : n,
        );
        copy(paths);
        return;
      }
      if (meta && e.key === "x") {
        e.preventDefault();
        const paths = Array.from(selectedPaths).map((n) =>
          currentPath ? `${currentPath}/${n}` : n,
        );
        cut(paths);
        return;
      }
      if (meta && e.key === "v") {
        e.preventDefault();
        paste();
        return;
      }

      // Select all
      if (meta && e.key === "a") {
        e.preventDefault();
        selectAll();
        return;
      }

      // Delete
      if (meta && e.key === "Backspace") {
        e.preventDefault();
        const paths = Array.from(selectedPaths).map((n) =>
          currentPath ? `${currentPath}/${n}` : n,
        );
        deleteFiles(paths);
        return;
      }

      // Duplicate
      if (meta && shift && e.key === "D") {
        e.preventDefault();
        const paths = Array.from(selectedPaths).map((n) =>
          currentPath ? `${currentPath}/${n}` : n,
        );
        duplicate(paths);
        return;
      }

      // New folder
      if (meta && shift && e.key === "N") {
        e.preventDefault();
        createFolder("New Folder");
        return;
      }

      // Toggle preview panel
      if (meta && shift && e.key === "I") {
        e.preventDefault();
        togglePreviewPanel();
        return;
      }

      // F2 for rename
      if (e.key === "F2" && selectedPaths.size === 1) {
        e.preventDefault();
        setRenamingPath(Array.from(selectedPaths)[0]);
        return;
      }

      // Enter: open folder or open file in Preview Window
      if (e.key === "Enter" && selectedPaths.size === 1 && !renamingPath) {
        e.preventDefault();
        const name = Array.from(selectedPaths)[0];
        const entry = entries.find((en) => en.name === name);
        if (entry?.type === "directory") {
          navigate(currentPath ? `${currentPath}/${name}` : name);
        } else if (entry) {
          openFile(currentPath ? `${currentPath}/${name}` : name);
        }
        return;
      }
  };

  const selectedName = selectedPaths.size === 1 ? Array.from(selectedPaths)[0] : null;
  const selectedEntry = selectedName ? entries.find((entry) => entry.name === selectedName) : null;
  const selectedKind = selectedEntry?.type === "file" ? "file" : selectedEntry?.type === "directory" ? "folder" : null;
  const selectedPath = selectedName ? (currentPath ? `${currentPath}/${selectedName}` : selectedName) : null;

  const creationMenu = !mobile && !showingTrash && !searchResults && !organizationDrivesVisible ? (
    <FileCreationMenu key={JSON.stringify([identity, currentPath])} xp={isXpExplorer}
      parentPath={currentPath} gatewayUrl={gatewayUrl} disabled={loading}
      onFileCreated={path => openFile(path, { mode: "source", focus: true })} />
  ) : null;

  return (
    <div
      ref={containerRef}
      data-file-browser
      className="flex flex-col h-full outline-none"
      // react-doctor-disable-next-line react-doctor/prefer-tag-over-role -- generic grouping landmark for the file-browser keyboard surface; no native HTML element maps to the ARIA group role on this layout container.
      role="group"
      aria-label="File browser"
      // react-doctor-disable-next-line react-doctor/no-noninteractive-tabindex -- intentional focus target: this container hosts the file browser keyboard shortcut handler (arrows, copy/paste, F2, Enter)
      tabIndex={0}
      onKeyDown={organizationDrivesVisible || showingTrash ? undefined : handleKeyDown}
      onDragStartCapture={organizationDrivesVisible || showingTrash ? undefined : event => {
        const entry = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-web-file-type=file]") : null;
        const path = entry?.dataset.webFilePath;
        if (path) startMatrixFileDrag(event.dataTransfer, path, identity, gatewayUrl);
      }}
      onDragEndCapture={endMatrixFileDrag}
    >
      <FileDownloadProvider>
      <div className="flex gap-2 border-b px-3 py-2 text-xs">
        <button type="button" aria-current={!organizationDrivesVisible && (!mobile || !showingTrash) ? "page" : undefined}
          onClick={() => {
            setShowingOrganizationDrives(false);
            if (mobile) setShowingTrash(false);
          }}
          className="rounded px-3 py-1.5 hover:bg-accent aria-[current=page]:bg-accent">My files</button>
        {mobile && !isXpExplorer && !organizationDrivesVisible ? <button type="button" aria-pressed={showingTrash}
          onClick={() => setShowingTrash(!showingTrash)}
          className="rounded px-3 py-1.5 hover:bg-accent aria-pressed:bg-accent">Trash</button> : null}
        {organizationDrivesAvailable ? <button type="button" aria-current={organizationDrivesVisible ? "page" : undefined}
          onClick={() => setShowingOrganizationDrives(true)}
          className="rounded px-3 py-1.5 hover:bg-accent aria-[current=page]:bg-accent">Organization drives</button> : null}
      </div>
      {fileError && !showingTrash && !organizationDrivesVisible ? <p role="alert" className="border-b px-3 py-2 text-xs text-destructive">{fileError}</p> : null}
      {selectedKind && selectedPath && !showingTrash && !searchResults && !organizationDrivesVisible
        ? <FileResourceSharing key={`${selectedKind}:${selectedPath}`} kind={selectedKind} path={selectedPath}
          containerClassName="flex justify-end border-b px-3 py-1.5" />
        : null}
      {organizationDrivesVisible ? <OrganizationDrivesView mobile={mobile} draftIdentity={identity} key={identity} requestedScopeId={activeDriveRequest?.scopeId} requestedIntentId={activeDriveRequest?.id} /> : isXpExplorer ? (
        <XpExplorer
          gatewayUrl={gatewayUrl}
          renamingPath={renamingPath}
          onStartRename={setRenamingPath}
          onCancelRename={() => setRenamingPath(null)}
          onOpenFile={openFile}
          onOpenInEditor={openInEditor}
          showingTrash={showingTrash}
          onTrashClick={() => setShowingTrash(!showingTrash)}
          creationMenu={creationMenu}
        />
      ) : (
        <>
          <FileBrowserToolbar mobile={mobile} creationMenu={creationMenu} />
          <div className="flex flex-1 min-h-0">
            {!mobile && (
              <FileBrowserSidebar
                onTrashClick={() => setShowingTrash(!showingTrash)}
                showingTrash={showingTrash}
              />
            )}
            <FileContextMenu onOpenFile={openFile} onOpenInEditor={!showingTrash ? openInEditor : undefined}>
              {/* ph-no-capture: the listing renders file names from the user home;
                  PostHog session replay blocks this element natively. */}
              <div className="ph-no-capture flex-1 min-w-0 overflow-auto">
                {showingTrash ? (
                  <TrashView gatewayUrl={gatewayUrl} />
                ) : searchResults ? (
                  <SearchResults onOpenFile={openFile} />
                ) : (
                  <FileBrowserContent
                    renamingPath={renamingPath}
                    onStartRename={setRenamingPath}
                    onCancelRename={() => setRenamingPath(null)}
                    onOpenFile={openFile}
                  />
                )}
              </div>
            </FileContextMenu>
            {!mobile && <PreviewPanel />}
          </div>
          {!mobile && <StatusBar />}
        </>
      )}
      <QuickLook gatewayUrl={gatewayUrl} onOpenFile={openFile} />
      {openWithNotice ? (
        <ShellNotificationPortal>
          <ShellNotificationCard className="flex items-center gap-3 rounded-lg border border-destructive/20 bg-destructive/10 px-4 py-2 text-xs text-destructive shadow-lg backdrop-blur-md">
            <span role="alert">{openWithNotice}</span>
            <button type="button" className="ml-auto rounded px-2 py-1 hover:bg-destructive/10" onClick={() => setOpenWithNotice(null)}>Dismiss</button>
          </ShellNotificationCard>
        </ShellNotificationPortal>
      ) : null}
      </FileDownloadProvider>
    </div>
  );
}
