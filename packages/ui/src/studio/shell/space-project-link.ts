import { StudioSpaceLinkedProjectSchema, type StudioSpace } from "@matrix-os/contracts/studio";
import type { StudioSpaceLinkedFolder } from "./studio-space-inline-create.js";
import type { StudioSpacesController } from "./studio-spaces.js";
import type { StudioSpaceProjectRepoResolver } from "./StudioSpaceSettingsControls.js";

/** Both entry points check the same owner, revision and checkout after the async repo lookup. */
export async function linkSpaceProject(
  controller: StudioSpacesController,
  space: StudioSpace,
  folder: StudioSpaceLinkedFolder,
  signal: AbortSignal,
  resolveProjectRepo?: StudioSpaceProjectRepoResolver,
) {
  signal.throwIfAborted();
  const authority = controller.captureAuthority();
  const proof = await resolveProjectRepo?.(folder, signal);
  const current = () =>
    !signal.aborted &&
    controller.captureAuthority() === authority &&
    controller.getSnapshot().spaces.some((entry) => entry.id === space.id && entry.revision === space.revision) &&
    (proof?.isCurrent() ?? true);
  if (!current()) return;
  const linkedProject = StudioSpaceLinkedProjectSchema.parse({ folder, ...(proof?.repoKey ? { repoKey: proof.repoKey } : {}) });
  await controller.update({ id: space.id, baseRevision: space.revision, linkedProject }, { signal, canDispatch: current });
}
