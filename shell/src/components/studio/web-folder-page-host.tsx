"use client";

import { z } from "zod/v4";
import { FolderFilesTab, requestFilesLocation, useFolderItemCount } from "@matrix-os/ui/files-explorer";
import { folderLiveItems, type FolderLiveItem, type FolderPageInfo, type StudioFolderPageHost } from "@matrix-os/ui/studio";
import { getGatewayUrl } from "@/lib/gateway";
import { openWebTerminalInFolder, openWebTerminalRef, useWebStudioTerminals } from "@/components/studio/use-web-studio-terminals";
import { webPanelComputer } from "@/components/studio/web-right-panel";

const READ_TIMEOUT_MS = 10_000;
const FolderMetadataSchema = z.object({ hasMetadata: z.boolean(), tabs: z.array(z.string().max(64)).max(32) });

function folderName(path: string): string {
  return path.split("/").filter(Boolean).at(-1) ?? "~";
}

/** WS-4's GET /api/projects/folder-metadata on this page's gateway; Web reaches only its own computer. Throws on failure. */
export async function readWebFolderInfo(
  computerId: string,
  path: string,
  signal: AbortSignal,
  options: { thisComputerId: string; gatewayUrl?: string; fetchImpl?: typeof fetch },
): Promise<FolderPageInfo> {
  if (computerId !== options.thisComputerId) throw new Error("Folder metadata is only readable on this computer");
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(`${options.gatewayUrl ?? getGatewayUrl()}/api/projects/folder-metadata?path=${encodeURIComponent(path)}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(READ_TIMEOUT_MS)]),
  });
  if (!response.ok) throw new Error(`Folder metadata failed (${response.status})`);
  const parsed = FolderMetadataSchema.parse(await response.json());
  return { hasMetadata: parsed.hasMetadata, git: parsed.tabs.includes("source-control") };
}

function WebFolderFilesTab({ computerId, path }: { computerId: string; path: string }) {
  const computer = webPanelComputer(computerId);
  return computer ? <FolderFilesTab computer={computer} path={path} /> : <p className="st-folder-card-text">This folder's files aren't reachable from the web.</p>;
}

function useWebFolderItemCount(computerId: string, path: string): number | null {
  return useFolderItemCount(webPanelComputer(computerId), path);
}

const NO_LIVE: readonly FolderLiveItem[] = [];

/**
 * Web Studio's StudioFolderPageContext value. Create it once (useMemo with stable callbacks): `readFolder` is a stable
 * function, so the page reloads metadata only when its folder changes. Web has no folder-scoped agent or chat start yet,
 * so those empty-state actions are left out.
 */
export function createWebFolderPageHost(options: {
  thisComputerId: string;
  thisComputerName: string;
  /** WebStudio's window opener ("Files", "__file-browser__"). */
  open(name: string, path: string): void;
  /** The sidebar's inline New row at this folder. */
  openNew(computerId: string, path: string): void;
}): StudioFolderPageHost {
  const { thisComputerId, thisComputerName } = options;
  function useWebFolderLive(computerId: string, path: string): readonly FolderLiveItem[] {
    const { sessions } = useWebStudioTerminals();
    return computerId === thisComputerId ? folderLiveItems(sessions, path) : NO_LIVE;
  }
  return {
    computerName: (computerId) => (computerId === thisComputerId ? thisComputerName : "another computer"),
    readFolder: (computerId, path, signal) => readWebFolderInfo(computerId, path, signal, { thisComputerId }),
    FilesTab: WebFolderFilesTab,
    useFolderItemCount: useWebFolderItemCount,
    useFolderLive: useWebFolderLive,
    openLive: (id) => openWebTerminalRef(id),
    openTerminal: (computerId, path) => {
      if (computerId === thisComputerId) void openWebTerminalInFolder(path, folderName(path));
    },
    openNew: options.openNew,
    showInFiles: (computerId, path) => {
      requestFilesLocation({ computerId, path });
      options.open("Files", "__file-browser__");
    },
  };
}
