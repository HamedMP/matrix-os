import { useMemo } from "react";
import { toast } from "sonner";
import { z } from "zod/v4";
import { projectAgentContextFileLocationRequest, projectAgentContextFilesPath } from "@matrix-os/ui/project-agent-context";
import { isHomeRelativeFolderPath, studioComputerIdForSlot } from "@matrix-os/contracts/studio";
import { FolderFilesTab, requestFilesLocation, useFolderItemCount, type FilesComputer } from "@matrix-os/ui/files-explorer";
import { FolderAgentTaskAction, FolderShareButton, folderLiveItems, folderRegistrationFromResponse, type FolderAgentTaskActionProps, type FolderLiveItem, type FolderPageInfo, type FolderRegistration, type StudioFolderPageHost } from "@matrix-os/ui/studio";
import { AppError } from "../../../../shared/app-error";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { useConnection } from "../../stores/connection";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { useShellSessions, type ShellSessionSummary } from "../../stores/shell-sessions";
import { useTabs } from "../../stores/tabs";
import { createStudioTerminalInFolder } from "../../lib/studio-terminal-host";
import type { ApiClient } from "../../lib/api";
import { nativeFilesProvider } from "../files/Ws9NativeFiles";
import { useThisComputerFilesComputer } from "../files/this-computer-files";
import { openDesktopFolderAgentTask, useDesktopFolderAgentTaskReady } from "../agents/studio-registrations";
import { useDesktopOrganizations } from "../collaboration/useDesktopOrganizations";
import { useDesktopProjectSharingContext } from "../project/DesktopProjectSharing";
import { openDesktopFolderSourceControl } from "../source-control/register-source-control-studio";
import { activateStudioTab, openStudioChatTab } from "./studio-actions";
import { useDesktopFlagLookup } from "./use-desktop-studio-flags";

const READ_TIMEOUT_MS = 10_000;
const REGISTER_TIMEOUT_MS = 10_000;
const SHARE_LAYERS = { popover: DESKTOP_Z_INDEX.popover };
const FolderMetadataSchema = z.object({ hasMetadata: z.boolean(), tabs: z.array(z.string().max(64)).max(32) });

/** The current Matrix computer's runtime slot when `computerId` names it, else null (This computer, SSH, another one). */
function currentSlotFor(computerId: string): string | null {
  const { runtimeSlot } = useConnection.getState();
  const slot = runtimeSlot ?? "primary";
  return computerId === studioComputerIdForSlot(slot) ? slot : null;
}

/** A project can appear in Library before its checkout has been reported by the computer. */
export async function readDesktopProjectRoot(computerId: string, project: { slug: string; id?: string | null }) {
  const runtimeSlot = currentSlotFor(computerId);
  const { api, authGeneration, userId, status } = useConnection.getState();
  if (!runtimeSlot || !api || status !== "signed-in" || !userId) return null;
  const route = projectAgentContextFileLocationRequest(project.slug, project.id ?? null);
  const body = await api.forSession({ runtimeSlot, authGeneration }).get<unknown>(route, { timeoutMs: READ_TIMEOUT_MS });
  const latest = useConnection.getState();
  if (latest.api !== api || latest.authGeneration !== authGeneration || latest.userId !== userId ||
      latest.status !== "signed-in" || currentSlotFor(computerId) !== runtimeSlot) return null;
  const root = projectAgentContextFilesPath(body);
  return root && isHomeRelativeFolderPath(root) ? root : null;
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

/**
 * ENG-767: WS-4's POST /api/projects/folder-target on the current Matrix computer: reuses or registers the exact
 * folder's own project (never an enclosing one) and answers its canonical path. Other computers are unavailable.
 */
export async function registerDesktopShareFolder(computerId: string, path: string, signal: AbortSignal): Promise<FolderRegistration> {
  const { api } = useConnection.getState();
  const slot = currentSlotFor(computerId);
  if (!api || !slot) return { ok: false, code: "unavailable" };
  return postDesktopFolderTarget(api.forRuntime(slot), path, signal);
}

async function postDesktopFolderTarget(api: ApiClient, path: string, signal: AbortSignal): Promise<FolderRegistration> {
  try {
    const body = await api.post<unknown>("/api/projects/folder-target", { path }, { timeoutMs: REGISTER_TIMEOUT_MS, signal });
    return folderRegistrationFromResponse(200, body);
  } catch (error: unknown) {
    if (error instanceof AppError) return folderRegistrationFromResponse(error.httpStatus ?? 503, { error: { code: error.detail ?? "unavailable" } });
    throw error;
  }
}

/** Use the signed-in renderer session for this exact runtime and forget a result if that session has changed. */
export async function registerDesktopAgentFolder(computerId: string, runtimeSlot: string, path: string, signal: AbortSignal): Promise<FolderRegistration | null> {
  const { api, status, authGeneration, userId } = useConnection.getState();
  if (!api || status !== "signed-in" || currentSlotFor(computerId) !== runtimeSlot || signal.aborted) return null;
  const generation = captureRuntimeGeneration();
  const result = await postDesktopFolderTarget(api.forSession({ runtimeSlot, authGeneration }), path, signal);
  const latest = useConnection.getState();
  if (signal.aborted || !latest.api || !isCurrentRuntimeGeneration(generation) || latest.authGeneration !== authGeneration ||
    latest.userId !== userId || latest.status !== "signed-in" || currentSlotFor(computerId) !== runtimeSlot) return null;
  return result;
}

function DesktopFolderAgentTask(props: FolderAgentTaskActionProps) {
  const slot = useConnection((state) => state.runtimeSlot ?? "primary");
  const runtimeSlot = props.computerId === studioComputerIdForSlot(slot) ? slot : null;
  const ready = useDesktopFolderAgentTaskReady(runtimeSlot);
  return <FolderAgentTaskAction {...props} runtimeSlot={runtimeSlot} ready={ready} register={registerDesktopAgentFolder} openTask={openDesktopFolderAgentTask} />;
}

/** Share… on a folder page: the current Matrix computer only, when the account has an organization. */
interface DesktopFolderShareProps { computerId: string; computerName: string; path: string; name: string; onRegistered(): void; shareRequest: number }

function DesktopFolderShare(props: DesktopFolderShareProps) {
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const current = props.computerId === studioComputerIdForSlot(runtimeSlot ?? "primary");
  const sharing = useDesktopProjectSharingContext(current);
  return current && sharing ? <DesktopFolderShareReady {...props} sharing={sharing} /> : null;
}

/** Mounted only for the current computer with collaboration available, so the membership listing is read only then. */
function DesktopFolderShareReady({ computerId, computerName, path, name, onRegistered, shareRequest, sharing }: DesktopFolderShareProps & {
  sharing: NonNullable<ReturnType<typeof useDesktopProjectSharingContext>>;
}) {
  const ownerActorId = useConnection((state) => state.userId);
  const listing = useDesktopOrganizations();
  const organizationName = listing.state === "loaded" ? listing.organizations.find((entry) => entry.organizationId === sharing.organizationId)?.name : undefined;
  const organization = sharing.organizationId && organizationName ? { id: sharing.organizationId, name: organizationName } : null;
  // No folder grant-confirm authority yet (WS-15): the picker stays unavailable, and nothing falls back to the legacy dialog.
  return (
    <FolderShareButton api={sharing.api} runtimeId={sharing.runtimeId} organization={organization} ownerActorId={ownerActorId}
      computerName={computerName} path={path} folderName={name}
      register={(signal) => registerDesktopShareFolder(computerId, path, signal)} onRegistered={onRegistered} shareRequest={shareRequest} layers={SHARE_LAYERS} />
  );
}

/** The current computer's terminals and agents in `path` (Electron sessions belong to the current Matrix computer). Pure. */
export function desktopFolderLive(sessions: readonly ShellSessionSummary[], currentComputerId: string, computerId: string, path: string): FolderLiveItem[] {
  if (computerId !== currentComputerId) return [];
  return folderLiveItems(sessions.map((session) => ({ ...session, title: session.subtitle ?? session.name })), path);
}

function useDesktopFolderComputer(computerId: string): FilesComputer | null {
  const api = useConnection((state) => state.api);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const { computer: local } = useThisComputerFilesComputer();
  return useMemo(() => {
    if (computerId === local.id) return local.provider ? local : null;
    const slot = runtimeSlot ?? "primary";
    if (!api || computerId !== studioComputerIdForSlot(slot)) return null;
    return { id: computerId, name: "Main computer", kind: "cloud", status: "online", provider: nativeFilesProvider(api.forRuntime(slot)) };
  }, [api, runtimeSlot, computerId, local]);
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
 * Electron Studio's StudioFolderPageContext value; create it once (useMemo). "Open terminal here" uses fid-shell's
 * createStudioTerminalInFolder (the window's Matrix computer only). Chat opens on that same computer.
 */
export function createDesktopFolderPageHost(options: {
  computerName(computerId: string): string;
  openNew(computerId: string, path: string): void;
  browseFolders?: StudioFolderPageHost["browseFolders"];
  /** Opens or focuses Studio's Files tab. */
  openFiles(): void;
}): StudioFolderPageHost {
  const openTerminalTab = (sessionName: string) => {
    const session = useShellSessions.getState().sessions.find((entry) => entry.name === sessionName);
    useTabs.getState().openTab({ kind: "terminal", title: session?.subtitle ?? sessionName, sessionName });
    const active = useTabs.getState().activeTabId;
    if (active) activateStudioTab(active);
  };
  return {
    computerName: options.computerName,
    browseFolders: options.browseFolders,
    readFolder: readDesktopFolderInfo,
    openSourceControl: openDesktopFolderSourceControl,
    FilesTab: DesktopFolderFilesTab,
    useFolderItemCount: useDesktopFolderItemCount,
    useFolderLive: useDesktopFolderLive,
    openLive: openTerminalTab,
    openTerminal: async (computerId, path, onCreated) => {
      const sessionName = await createStudioTerminalInFolder(computerId, path);
      if (sessionName) { openTerminalTab(sessionName); onCreated?.(sessionName); }
      else toast.error("Couldn't start a terminal in this folder. Try again.");
    },
    openNew: options.openNew,
    openChat: (computerId, chatId, title) => {
      if (currentSlotFor(computerId)) openStudioChatTab(chatId, title);
    },
    showInFiles: (computerId, path) => {
      requestFilesLocation({ computerId, path });
      options.openFiles();
    },
    ShareButton: DesktopFolderShare,
    StartAgentAction: DesktopFolderAgentTask,
    useFlagLookup: useDesktopFlagLookup,
  };
}
