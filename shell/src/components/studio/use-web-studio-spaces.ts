import { studioFolderMetadataPath } from "@matrix-os/client";
import { useState } from "react";
import { createStudioSpacesController, useStudioSpaces } from "@matrix-os/ui/studio";
import { isHomeRelativeFolderPath, StudioSpaceRepoKeySchema } from "@matrix-os/contracts/studio";
import { z } from "zod/v4";
import { getGatewayUrl } from "@/lib/gateway";
import { getShellMatrixClient } from "@/lib/matrix-client";
import type { HostedWebTerminalBinding } from "@/lib/web-terminal-binding";
import type { StudioSpaceProjectRepoResolver } from "@matrix-os/ui/studio";

const FolderRepositoryProof = z.object({ repoKey: StudioSpaceRepoKeySchema.nullable().optional() });

export function createWebSpaceProjectRepoResolver(
  binding: HostedWebTerminalBinding | null, ownerId: string | null | undefined,
): StudioSpaceProjectRepoResolver | undefined {
  if (!binding || !ownerId || binding.target.ownerId !== ownerId) return undefined;
  return async ({ computer, path }, signal) => {
    const isCurrent = () => !signal.aborted && !binding.signal.aborted && getGatewayUrl() === binding.documentGatewayUrl;
    const retired = () => new DOMException("The selected computer changed", "AbortError");
    if (!isCurrent() || computer.kind !== "runtime" || computer.runtimeSlot !== binding.target.runtimeSlot || !isHomeRelativeFolderPath(path)) throw retired();
    const response = await binding.requestWhen(studioFolderMetadataPath(path, true), { signal, timeoutMs: 10_000 }, isCurrent);
    if (!response || !isCurrent()) throw retired();
    if (response.status === 400) return { repoKey: null, isCurrent };
    if (!response.ok) throw new Error("Couldn't verify the linked project");
    const proof = FolderRepositoryProof.parse(await response.json());
    if (!isCurrent()) throw retired();
    return { repoKey: proof.repoKey ?? null, isCurrent };
  };
}

export function useWebStudioSpaces(userId: string | null | undefined, sessionId: string | null | undefined) {
  const [spacesController] = useState(createStudioSpacesController);
  const spaceAuthorityKey = userId && sessionId ? JSON.stringify([userId, sessionId]) : null;
  const client = spaceAuthorityKey ? getShellMatrixClient().studio.spaces : null;
  const spacesSnapshot = useStudioSpaces(spacesController, spaceAuthorityKey, client);
  return { spacesController, spacesSnapshot, spaceAuthorityKey };
}
