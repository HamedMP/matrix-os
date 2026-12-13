import { useLibrary } from "../shell/LibraryContext.js";
import { createContext, useContext, useEffect, useState, type ComponentType } from "react";
import { Folder } from "lucide-react";
import { isHomeRelativeFolderPath, STUDIO_V2_FOLDER_SHARE_FLAG, type StudioTabRef } from "@matrix-os/contracts/studio";
import { registerTabSurface, tabSurfaces, type TabSurfaceProps } from "../registry/registries.js";
import { studioHost } from "../registry/studio-host.js";
import { EmptyState } from "../shell/EmptyState.js";
import { useFolderSourceControl, type OpenFolderSourceControl } from "../../source-control/FolderSourceControl.js";
import { SOURCE_CONTROL_FLAG } from "../../source-control/register-source-control-studio.js";
import { STUDIO_V2_CHAT_FLAG } from "../../chat/studio-v2-chat-flag.js";
import { FOLDER_SOURCE_CONTROL_TAB, FolderPage, type FolderLiveItem } from "./FolderPage.js";
import type { FolderAgentTaskActionProps } from "./FolderAgentTaskAction.js";
import { requestFolderShare, takeFolderShareRequest, useFolderShareRequestVersion } from "./folder-share-request.js";
import { useFolderChat } from "./use-folder-chat.js";

/** The folder page's builtin tab path (Figma 99.1; Hamed 14:4x: a project is a folder with metadata). */
export const FOLDER_PAGE_PATH = "__folder__";

/** What the host knows about a folder beyond its files (WS-4's GET /api/projects/folder-metadata). */
export interface FolderPageInfo {
  hasMetadata: boolean;
  /** The folder is a git work tree (the metadata's source-control tab). */
  git: boolean;
}

/**
 * Each host's folder data and actions (Web Studio, Electron Studio), given through StudioFolderPageContext. Keep the
 * value stable (memoized): `readFolder` reloads when it changes. The two hooks run on every render of the page.
 */
export interface StudioFolderPageHost {
  computerName(computerId: string): string;
  readFolder(computerId: string, path: string, signal: AbortSignal): Promise<FolderPageInfo>;
  /** WS-9's FolderFilesTab bound to the host's Files computer. */
  FilesTab: ComponentType<{ computerId: string; path: string }>;
  /** First use registers the folder and opens Source control using that computer's project. */
  openSourceControl?: OpenFolderSourceControl;
  /** WS-9's useFolderItemCount: null while loading or when the folder can't be listed. */
  useFolderItemCount(computerId: string, path: string): number | null;
  /** Agents, terminals and chats whose folder is this one or inside it. */
  useFolderLive(computerId: string, path: string): readonly FolderLiveItem[];
  openLive(id: string): void;
  /** Omitted while the host has no way to start a terminal in a given folder (the button hides). */
  openTerminal?(computerId: string, path: string, onCreated?: (address: string) => void): void;
  openNew?(computerId: string, path: string): void;
  showInFiles?(computerId: string, path: string): void;
  browseFolders?(computerId: string, path: string): void;
  StartAgentAction?: ComponentType<FolderAgentTaskActionProps>;
  openChat?(computerId: string, chatId: string, title: string): void;
  /**
   * Share… for this folder (ENG-767): registers the exact folder through WS-4's folder-target, then opens the project
   * share. Never rendered for home itself. `onRegistered` re-reads the folder, whose project tabs then exist.
   */
  ShareButton?: ComponentType<{ computerId: string; computerName: string; path: string; name: string; onRegistered(): void; shareRequest: number }>;
  /** The host's Studio flag lookup (a hook). Share shows only while `studio_v2_folder_share` is on. */
  useFlagLookup(): (flag: string) => boolean;
}

export const StudioFolderPageContext = createContext<StudioFolderPageHost | null>(null);

function folderName(path: string): string {
  return path.split("/").filter(Boolean).at(-1) ?? "~";
}

/** The `{ computerId, path }` a folder page tab shows, or null for any other ref. */
export function folderPageTarget(ref: StudioTabRef | null | undefined): { computerId: string; path: string } | null {
  if (ref?.kind !== "builtin" || ref.path !== FOLDER_PAGE_PATH) return null;
  const path = ref.params?.path;
  return typeof path === "string" && isHomeRelativeFolderPath(path) ? { computerId: ref.computerId, path } : null;
}

export function isFolderPageRef(ref: StudioTabRef | null | undefined): boolean {
  return folderPageTarget(ref) !== null;
}

/**
 * Opens (or focuses) a folder's page through the bound Studio host; an unsafe path opens nothing. `share: true` also
 * starts that page's Share… once (never for home); the request stays out of the tab ref, so a restore never repeats it.
 */
export function openFolderPage({ computerId, path, share = false }: { computerId: string; path: string; share?: boolean }): void {
  if (!isHomeRelativeFolderPath(path)) {
    console.warn("[studio] folder page: refused an unsafe folder path");
    return;
  }
  if (share && path !== "") requestFolderShare(computerId, path);
  studioHost.host.openTab({ kind: "builtin", computerId, path: FOLDER_PAGE_PATH, params: { path } }, { title: folderName(path) });
}

function FolderWorkList({ live, onOpen }: { live: readonly FolderLiveItem[]; onOpen: (id: string) => void }) {
  if (live.length === 0) return <p className="st-folder-card-text">Nothing is running in this folder.</p>;
  return (
    <ul className="st-folder-live st-folder-card">
      {live.map((item) => (
        <li key={item.id}>
          <button type="button" className="st-folder-live-row" onClick={() => onOpen(item.id)}>
            <span className="st-folder-live-text"><span className="st-folder-live-title">{item.title}</span><span className="st-folder-live-detail">{item.detail}</span></span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function FolderPageView({ host, computerId, path, active }: { host: StudioFolderPageHost; computerId: string; path: string; active: boolean }) {
  const library = useLibrary();
  const projects = library?.scopes.Projects.filter(row => row.scope.kind === "project" && row.scope.computerId === computerId && row.path === path);
  const project = projects?.length === 1 ? projects[0] : undefined;
  const itemCount = host.useFolderItemCount(computerId, path);
  const live = host.useFolderLive(computerId, path);
  const [info, setInfo] = useState<FolderPageInfo | null>(null);
  const [tab, setTab] = useState("files");
  const [reads, setReads] = useState(0);
  const [shareRequest, setShareRequest] = useState(0);
  const shareRequests = useFolderShareRequestVersion();
  const isFlagOn = host.useFlagLookup();
  const { readFolder, FilesTab, ShareButton, StartAgentAction, openChat } = host;
  const refreshFolder = () => setReads((count) => count + 1);
  const folderChat = useFolderChat({ active, computerId, path, openChat: openChat && isFlagOn(STUDIO_V2_CHAT_FLAG) ? (target, id, title) => {
    openChat(target, id, title);
    refreshFolder();
  } : undefined });
  const openSourceControl = path && info?.git && isFlagOn(SOURCE_CONTROL_FLAG) ? host.openSourceControl : undefined;
  const sourceControl = useFolderSourceControl(openSourceControl, computerId, path);
  // ENG-767: hidden until the common picker replaces the legacy org-wide confirmation (studio_v2_folder_share).
  const shareable = ShareButton !== undefined && path !== "" && isFlagOn(STUDIO_V2_FOLDER_SHARE_FLAG);
  // A sidebar Share… for this folder (openFolderPage share: true), on mount or while this page is already open.
  useEffect(() => {
    if (shareable && takeFolderShareRequest(computerId, path)) setShareRequest((count) => count + 1);
  }, [shareRequests, shareable, computerId, path]);
  useEffect(() => {
    const controller = new AbortController();
    readFolder(computerId, path, controller.signal).then(
      (next) => { if (!controller.signal.aborted) setInfo(next); },
      (error: unknown) => { if (!controller.signal.aborted) console.warn("[studio] folder metadata unavailable", error instanceof Error ? error.name : "UnknownError"); },
    );
    return () => controller.abort();
  }, [readFolder, computerId, path, reads]);
  const at = <T,>(action: ((computerId: string, path: string) => T) | undefined) => (action ? () => { action(computerId, path); } : undefined);
  return (
    <FolderPage
      projectTitle={project ? {row:project,name:project.label,rename:active ? library?.projectRename?.(project) : undefined} : undefined}
      computerName={host.computerName(computerId)}
      path={path}
      itemCount={itemCount}
      git={info?.git ? {} : null}
      hasMetadata={info?.hasMetadata ?? null}
      tabs={[
        { id: "files", label: "Files", ...(itemCount !== null ? { count: itemCount } : {}), content: <FilesTab computerId={computerId} path={path} /> },
        { id: "work", label: "Work", count: live.length, content: <FolderWorkList live={live} onOpen={host.openLive} /> },
        ...(openSourceControl ? [{ id: FOLDER_SOURCE_CONTROL_TAB, label: "Source control", content: sourceControl.content }] : []),
      ]}
      activeTab={tab}
      onTabChange={(next) => {
        if (next === FOLDER_SOURCE_CONTROL_TAB) sourceControl.select();
        setTab(next);
      }}
      live={live}
      onOpenLive={host.openLive}
      onOpenWork={() => setTab("work")}
      onOpenTerminal={at(host.openTerminal)}
      onNew={at(host.openNew)}
      onShowInFiles={at(host.showInFiles)}
      onBrowseFolders={active ? at(host.browseFolders) : undefined}
      startAgentAction={StartAgentAction && isFlagOn("studio_v2_agents") ? <StartAgentAction computerId={computerId} path={path} active={active} onRegistered={refreshFolder} /> : undefined}
      onNewChat={folderChat.create}
      newChatStatus={folderChat.status}
      {...(ShareButton && shareable ? { share: <ShareButton computerId={computerId} computerName={host.computerName(computerId)} path={path} name={folderName(path)} shareRequest={shareRequest} onRegistered={refreshFolder} /> } : {})}
    />
  );
}

/** The `__folder__` tab: the folder page from the host's data, or where it lives when no Studio host is mounted. */
export function FolderPageSurface({ tabRef, active = true }: Partial<TabSurfaceProps>) {
  const host = useContext(StudioFolderPageContext);
  const target = folderPageTarget(tabRef);
  if (!host || !target) {
    return <EmptyState icon={Folder} title="Open this folder in Studio" description="Folder pages show in Studio, beside the computer the folder is on." />;
  }
  return <FolderPageView key={`${target.computerId}\n${target.path}`} host={host} computerId={target.computerId} path={target.path} active={active} />;
}

export function registerFolderPageSurface(): void {
  if (tabSurfaces.get(`builtin:${FOLDER_PAGE_PATH}`)) return;
  registerTabSurface({ id: `builtin:${FOLDER_PAGE_PATH}`, kind: "builtin", path: FOLDER_PAGE_PATH, title: "Folder", icon: Folder, component: FolderPageSurface });
}
