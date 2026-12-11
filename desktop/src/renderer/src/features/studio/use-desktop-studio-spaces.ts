import { isHomeRelativeFolderPath, StudioSpaceRepoKeySchema, type StudioSpaceLinkedFolder } from "@matrix-os/contracts/studio";
import { AppError } from "../../../../shared/app-error";
import { z } from "zod/v4";
import type { SidebarSpaceItemFact } from "@matrix-os/ui/studio/model";
import type { LocalTerminalFact } from "../../../../shared/local-terminals";
import { useMemo, useState } from "react";
import { createStudioSpacesController, useStudioSpaces, type StudioScopeSpaceIdentity, type StudioSpacesController } from "@matrix-os/ui/studio";
import { createSessionMatrixClient } from "../../lib/matrix-client";
import { useConnection } from "../../stores/connection";

/** One owner collection per Desktop Studio mount, authorized by the current native session. */
export function useDesktopStudioSpaces() {
  const [controller] = useState(createStudioSpacesController);
  const api = useConnection((state) => state.api);
  const ownerId = useConnection((state) => state.status === "signed-in" ? state.userId : null);
  const platformHost = useConnection((state) => state.platformHost);
  const authGeneration = useConnection((state) => state.authGeneration);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authorityKey = ownerId && platformHost && runtimeSlot
    ? JSON.stringify([ownerId, platformHost, authGeneration, runtimeSlot]) : null;
  const client = useMemo(() => authorityKey && runtimeSlot && api && typeof api.forSession === "function"
    ? createSessionMatrixClient(api, { authGeneration, runtimeSlot }).studio?.spaces ?? null
    : null, [api, authorityKey, authGeneration, runtimeSlot]);
  const snapshot = useStudioSpaces(controller, authorityKey, client);
  return { controller, snapshot, authorityKey };
}

/** Native launch evidence follows the exact core address and creation. */
export function bindNativeSpaceLaunch(
  items: readonly SidebarSpaceItemFact[], facts: ReadonlyMap<string, LocalTerminalFact>,
): SidebarSpaceItemFact[] {
  return items.map((record) => {
    const { item } = record;
    if (item.kind !== "native-terminal") return record;
    const fact = facts.get(item.address);
    if (!fact || fact.finished || fact.createdAtMs !== item.createdAtMs || !fact.launch) return record;
    const { cwd, repoKey } = fact.launch;
    return { ...record, launch: { item, folder: { computer: item.computer, path: cwd }, ...(repoKey ? { repoKey } : {}) } };
  });
}

/** A delayed native action belongs to the exact saved Space revision and folder. */
export function bindDesktopLocalSpaceLink(
  controller: StudioSpacesController, space: StudioScopeSpaceIdentity | undefined, absolute: string, deviceId: string | undefined,
): (() => boolean) | null {
  const authority = controller.captureAuthority();
  if (!authority || !space || !deviceId) return null;
  return () => {
    const snapshot = controller.getSnapshot();
    if (controller.captureAuthority() !== authority || snapshot.status !== "ready") return false;
    const record = snapshot.spaces.find(({ id, revision }) => id === space.id && revision === space.revision);
    const linked = record?.linkedProject?.folder;
    return linked?.path === absolute && linked.computer.kind === "native"
      && linked.computer.deviceId === deviceId && linked.computer.sshHost === null;
  };
}


const RepoProofSchema = z.object({ repoKey: StudioSpaceRepoKeySchema.nullable().optional() });

/** Read optional repository proof from the same authorized runtime that owns the folder. */
export async function resolveDesktopSpaceProjectRepo(folder: StudioSpaceLinkedFolder, signal: AbortSignal) {
  const { api, status, userId, runtimeSlot, authGeneration, platformHost } = useConnection.getState();
  const isCurrent = () => {
    const live = useConnection.getState();
    return !signal.aborted && status === "signed-in" && live.status === "signed-in" && Boolean(userId && platformHost)
      && live.api === api && live.userId === userId && live.runtimeSlot === runtimeSlot
      && live.authGeneration === authGeneration && live.platformHost === platformHost;
  };
  const retired = () => new DOMException("Space folder authority changed", "AbortError");
  if (!isCurrent()) throw retired();
  if (folder.computer.kind === "native") return { repoKey: null, isCurrent };
  if (!api || !runtimeSlot || folder.computer.runtimeSlot !== runtimeSlot || !isHomeRelativeFolderPath(folder.path)) throw retired();
  const query = new URLSearchParams({ path: folder.path, repo: "link-v1" });
  let response: unknown;
  try {
    response = await api.forSession({ authGeneration, runtimeSlot }).get(`/api/projects/folder-metadata?${query}`, { signal, timeoutMs: 10_000 });
  } catch (error: unknown) {
    if (!isCurrent()) throw retired();
    if (error instanceof AppError && error.httpStatus === 400) return { repoKey: null, isCurrent };
    throw error;
  }
  if (!isCurrent()) throw retired();
  return { repoKey: RepoProofSchema.parse(response).repoKey ?? null, isCurrent };
}
