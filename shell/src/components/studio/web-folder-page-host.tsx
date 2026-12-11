"use client";

import { useAuth } from "@clerk/nextjs";
import { z } from "zod/v4";
import { FolderFilesTab, requestFilesLocation, useFolderItemCount } from "@matrix-os/ui/files-explorer";
import { FolderAgentTaskAction, FolderShareButton, folderLiveItems, folderRegistrationFromResponse, type FolderAgentTaskActionProps, type FolderLiveItem, type FolderPageInfo, type FolderRegistration, type StudioFolderPageHost } from "@matrix-os/ui/studio";
import { useBrowserOrigin } from "@/hooks/useBrowserOrigin";
import { CollaborationOrganization, useShellCollaborationApi } from "@/lib/collaboration-organization";
import { useCollaborationOrganization } from "@/lib/collaboration-organization-state";
import { useWebCollaborationRuntimeId } from "@/lib/collaboration-runtime-id";
import { getGatewayUrl } from "@/lib/gateway";
import { currentDocumentSlot } from "@/lib/agent-terminal-open";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { openWebTerminalInFolder, openWebTerminalRef, useWebStudioTerminals } from "@/components/studio/use-web-studio-terminals";
import { webPanelComputer } from "@/components/studio/web-right-panel";
import { useShellFlagLookup } from "@/components/studio/use-shell-studio-flags";
import { openWebFolderSourceControl } from "@/components/source-control/register-source-control-studio";
import { openWebFolderAgentTask, useWebFolderAgentTaskReady } from "@/components/agents/studio-registrations";

const READ_TIMEOUT_MS = 10_000;
const REGISTER_TIMEOUT_MS = 10_000;
const SHARE_LAYERS = { popover: SHELL_Z_INDEX.popover };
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

/**
 * ENG-767: WS-4's POST /api/projects/folder-target on this page's gateway: reuses or registers the exact folder's own
 * project (never an enclosing one) and answers its canonical path. Never throws for an HTTP refusal.
 */
export async function registerWebShareFolder(
  path: string,
  signal: AbortSignal,
  options: { gatewayUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<FolderRegistration> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(`${options.gatewayUrl ?? getGatewayUrl()}/api/projects/folder-target`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ path }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(REGISTER_TIMEOUT_MS)]),
  });
  let body: unknown = null;
  try { body = await response.json(); }
  catch (error: unknown) { console.warn("[studio] folder share: unreadable registration reply", error instanceof Error ? error.name : "UnknownError"); }
  return folderRegistrationFromResponse(response.status, body);
}

function webFolderAgentSlot(computerId: string, thisComputerId: string, gatewayUrl: string): string | null {
  if (computerId !== thisComputerId) return null;
  const slot = currentDocumentSlot();
  return slot === "primary" || gatewayUrl.endsWith(`/~runtime/${slot}`) ? slot : null;
}

/** Reuse the folder's document gateway and refuse to open a result after the document target moved. */
export async function registerWebAgentFolder(
  computerId: string, runtimeSlot: string, path: string, signal: AbortSignal,
  options: { thisComputerId: string; fetchImpl?: typeof fetch },
): Promise<FolderRegistration | null> {
  const gatewayUrl = getGatewayUrl();
  if (signal.aborted || webFolderAgentSlot(computerId, options.thisComputerId, gatewayUrl) !== runtimeSlot) return null;
  const result = await registerWebShareFolder(path, signal, { gatewayUrl, fetchImpl: options.fetchImpl });
  return !signal.aborted && getGatewayUrl() === gatewayUrl && currentDocumentSlot() === runtimeSlot ? result : null;
}

function WebFolderAgentTask({ thisComputerId, ...props }: FolderAgentTaskActionProps & { thisComputerId: string }) {
  const browserOrigin = useBrowserOrigin();
  const runtimeSlot = browserOrigin ? webFolderAgentSlot(props.computerId, thisComputerId, getGatewayUrl()) : null;
  const ready = useWebFolderAgentTaskReady(runtimeSlot);
  return <FolderAgentTaskAction {...props} runtimeSlot={runtimeSlot} ready={ready} openTask={openWebFolderAgentTask}
    register={(computerId, slot, path, signal) => registerWebAgentFolder(computerId, slot, path, signal, { thisComputerId })} />;
}

interface WebFolderShareProps {
  thisComputerId: string; computerId: string; computerName: string; path: string; name: string; onRegistered(): void; shareRequest: number;
}

/** Share… on a folder page: this computer only (Web reaches only its own gateway), when the account has an organization. */
function WebFolderShare(props: WebFolderShareProps) {
  const { status } = useCollaborationOrganization();
  // A status other than "none" means Clerk is mounted (the layout provides "none" without it), so useAuth is safe below.
  return status !== "none" && props.computerId === props.thisComputerId ? <WebFolderShareSignedIn {...props} /> : null;
}

function WebFolderShareSignedIn({ computerName, path, name, onRegistered, shareRequest }: WebFolderShareProps) {
  const platformHost = useBrowserOrigin();
  const { userId } = useAuth();
  const api = useShellCollaborationApi(platformHost, true);
  const runtimeId = useWebCollaborationRuntimeId(true);
  if (!api) return null;
  // No folder grant-confirm authority yet (WS-15): the picker stays unavailable, and nothing falls back to the legacy dialog.
  return (
    <CollaborationOrganization>
      {(organizationId, organizationName) => (
        <FolderShareButton api={api} runtimeId={runtimeId} organization={organizationId ? { id: organizationId, name: organizationName ?? "your organization" } : null}
          ownerActorId={userId ?? null} computerName={computerName} path={path} folderName={name}
          register={(signal) => registerWebShareFolder(path, signal)} onRegistered={onRegistered} shareRequest={shareRequest} layers={SHARE_LAYERS} />
      )}
    </CollaborationOrganization>
  );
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
 * function, so the page reloads metadata only when its folder changes.
 */
export function createWebFolderPageHost(options: {
  thisComputerId: string;
  thisComputerName: string;
  /** WebStudio's window opener ("Files", "__file-browser__"). */
  open(name: string, path: string): void;
  /** The sidebar's inline New row at this folder. */
  openNew(computerId: string, path: string): void;
  openChat?(chatId: string): void;
  browseFolders?(computerId: string, path: string): void;
}): StudioFolderPageHost {
  const { thisComputerId, thisComputerName, openChat } = options;
  function useWebFolderLive(computerId: string, path: string): readonly FolderLiveItem[] {
    const { sessions } = useWebStudioTerminals();
    return computerId === thisComputerId ? folderLiveItems(sessions, path) : NO_LIVE;
  }
  return {
    computerName: (computerId) => (computerId === thisComputerId ? thisComputerName : "another computer"),
    readFolder: (computerId, path, signal) => readWebFolderInfo(computerId, path, signal, { thisComputerId }),
    openSourceControl: async (computerId, path, signal) => {
      if (computerId !== thisComputerId) throw new Error("Source control is only available on this computer");
      return openWebFolderSourceControl(path, signal);
    },
    FilesTab: WebFolderFilesTab,
    useFolderItemCount: useWebFolderItemCount,
    useFolderLive: useWebFolderLive,
    openLive: (id) => openWebTerminalRef(id),
    openTerminal: (computerId, path) => {
      if (computerId === thisComputerId) void openWebTerminalInFolder(path, folderName(path));
    },
    openNew: options.openNew,
    browseFolders: options.browseFolders,
    ...(openChat ? { openChat: (computerId, chatId) => { if (computerId === thisComputerId) openChat(chatId); } } : {}),
    showInFiles: (computerId, path) => {
      requestFilesLocation({ computerId, path });
      options.open("Files", "__file-browser__");
    },
    ShareButton: (props) => <WebFolderShare thisComputerId={thisComputerId} {...props} />,
    StartAgentAction: (props) => <WebFolderAgentTask thisComputerId={thisComputerId} {...props} />,
    useFlagLookup: useShellFlagLookup,
  };
}
