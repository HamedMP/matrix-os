import { useMemo } from "react";
import { z } from "zod/v4";
import { studioComputerIdForSlot } from "@matrix-os/contracts/studio";
import { FolderFilesTab, requestFilesLocation, useFolderItemCount, type FilesComputer } from "@matrix-os/ui/files-explorer";
import { folderLiveItems, type FolderLiveItem, type FolderPageInfo, type StudioFolderPageHost } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { useShellSessions, type ShellSessionSummary } from "../../stores/shell-sessions";
import { useTabs } from "../../stores/tabs";
import { nativeFilesProvider } from "../files/Ws9NativeFiles";
import { activateStudioTab } from "./studio-actions";

const READ_TIMEOUT_MS = 10_000;
const FolderMetadataSchema = z.object({ hasMetadata: z.boolean(), tabs: z.array(z.string().max(64)).max(32) });

/** The current Matrix computer's runtime slot when `computerId` names it, else null (This computer, SSH, another one). */
function currentSlotFor(computerId: string): string | null {
  const { runtimeSlot } = useConnection.getState();
  const slot = runtimeSlot ?? "primary";
  return computerId === studioComputerIdForSlot(slot) ? slot : null;
}

/**
 * WS-4's GET /api/projects/folder-metadata through the current Matrix computer's client. This computer has no gateway
 * until the local profile (spec 2800), and only the active computer is read (the platform routes by the sign-in's
 * computer). Throws on failure.
 */
export async function readDesktopFolderInfo(computerId: string, path: string, signal: AbortSignal): Promise<FolderPageInfo> {
  const { api } = useConnection.getState();
  const slot = currentSlotFor(computerId);
  if (!api || !slot) throw new Error("Folder metadata is only readable on the current Matrix computer");
  const body = await api.forRuntime(slot).get<unknown>(`/api/projects/folder-metadata?path=${encodeURIComponent(path)}`, { timeoutMs: READ_TIMEOUT_MS, signal });
  const parsed = FolderMetadataSchema.parse(body);
  return { hasMetadata: parsed.hasMetadata, git: parsed.tabs.includes("source-control") };
}

/** The current computer's terminals and agents in `path` (Electron sessions belong to the current Matrix computer). Pure. */
export function desktopFolderLive(sessions: readonly ShellSessionSummary[], currentComputerId: string, computerId: string, path: string): FolderLiveItem[] {
  if (computerId !== currentComputerId) return [];
  return folderLiveItems(sessions.map((session) => ({ ...session, title: session.subtitle ?? session.name })), path);
}

function useDesktopFolderComputer(computerId: string): FilesComputer | null {
  const api = useConnection((state) => state.api);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  return useMemo(() => {
    const slot = runtimeSlot ?? "primary";
    if (!api || computerId !== studioComputerIdForSlot(slot)) return null;
    return { id: computerId, name: "Main computer", kind: "cloud", status: "online", provider: nativeFilesProvider(api.forRuntime(slot)) };
  }, [api, runtimeSlot, computerId]);
}

function DesktopFolderFilesTab({ computerId, path }: { computerId: string; path: string }) {
  const computer = useDesktopFolderComputer(computerId);
  return computer ? <FolderFilesTab computer={computer} path={path} /> : <p className="st-folder-card-text">This folder's files aren't reachable from here yet.</p>;
}

function useDesktopFolderItemCount(computerId: string, path: string): number | null {
  return useFolderItemCount(useDesktopFolderComputer(computerId), path);
}

function useDesktopFolderLive(computerId: string, path: string): readonly FolderLiveItem[] {
  const sessions = useShellSessions((state) => state.sessions);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  return useMemo(() => desktopFolderLive(sessions, studioComputerIdForSlot(runtimeSlot ?? "primary"), computerId, path), [sessions, runtimeSlot, computerId, path]);
}

/**
 * Electron Studio's StudioFolderPageContext value; create it once (useMemo). No `openTerminal` yet: Electron's
 * new-terminal path takes no folder (the same reason the inline row has no Terminal mode), so the button hides rather
 * than open a terminal elsewhere. No folder-scoped agent or chat start either.
 */
export function createDesktopFolderPageHost(options: {
  computerName(computerId: string): string;
  openNew(computerId: string, path: string): void;
  /** Opens or focuses Studio's Files tab. */
  openFiles(): void;
}): StudioFolderPageHost {
  return {
    computerName: options.computerName,
    readFolder: readDesktopFolderInfo,
    FilesTab: DesktopFolderFilesTab,
    useFolderItemCount: useDesktopFolderItemCount,
    useFolderLive: useDesktopFolderLive,
    openLive: (id) => {
      const session = useShellSessions.getState().sessions.find((entry) => entry.name === id);
      useTabs.getState().openTab({ kind: "terminal", title: session?.subtitle ?? id, sessionName: id });
      const active = useTabs.getState().activeTabId;
      if (active) activateStudioTab(active);
    },
    openNew: options.openNew,
    showInFiles: (computerId, path) => {
      requestFilesLocation({ computerId, path });
      options.openFiles();
    },
  };
}
