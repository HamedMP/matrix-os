import { createHash } from "node:crypto";
import { StudioHostedProjectCheckoutResponseSchema, type StudioProjectId } from "@matrix-os/contracts/studio";
import { isFsError } from "./app-gallery/pinned-directory.js";
import { canonicalProjectFolder } from "./project-folder-path.js";
import type { createProjectManager, ProjectConfig } from "./project-manager.js";
import type { OwnerScope } from "./state-ops.js";
import { observeHostedCheckoutMetadata } from "./studio-hosted-checkout-metadata.js";

const MAX_ACTIVE_READS = 8;
const missing = { ok: false, status: 404, error: { code: "not_found", message: "Project checkout was not found" } } as const;
const changed = { ok: false, status: 409, error: { code: "target_changed", message: "Project checkout changed. Reopen it and try again" } } as const;
const unavailable = { ok: false, status: 503, error: { code: "unavailable", message: "Project checkout is unavailable" } } as const;

export function createHostedStudioProjectCheckoutReader(options: {
  homePath: string;
  manager: Pick<ReturnType<typeof createProjectManager>, "getProjectById" | "getProject" | "resolveProjectWorkingDirectory">;
}) {
  let activeReads = 0;
  const { homePath, manager } = options;
  async function folderFor(project: ProjectConfig) {
    const directory = await manager.resolveProjectWorkingDirectory(project);
    return directory ? canonicalProjectFolder(homePath, directory) : null;
  }
  return async (projectId: StudioProjectId, computerId: string, ownerScope: OwnerScope, signal: AbortSignal) => {
    if (activeReads >= MAX_ACTIVE_READS) return unavailable;
    activeReads += 1;
    try {
      signal.throwIfAborted();
      const current = await manager.getProjectById(ownerScope, projectId);
      if (!current.ok) return current;
      const folder = await folderFor(current.project);
      if (!folder) return missing;
      const observation = await observeHostedCheckoutMetadata(folder.home, folder.directory, signal);
      if (!observation) return unavailable;

      const latest = await manager.getProject(current.project.slug, ownerScope);
      if (!latest.ok || latest.project.id !== projectId) return changed;
      const freshFolder = await folderFor(latest.project);
      if (freshFolder?.directory !== folder.directory || freshFolder.home !== folder.home) return changed;
      const fresh = await observeHostedCheckoutMetadata(freshFolder.home, freshFolder.directory, signal);
      if (fresh?.identity !== observation.identity || fresh.markerIdentity !== observation.markerIdentity) return changed;
      signal.throwIfAborted();

      const checkoutId = `checkout_${createHash("sha256")
        .update(JSON.stringify([ownerScope, computerId, projectId, folder.path, observation.identity])).digest("hex")}`;
      const ref = { projectId, computerId, checkoutId };
      const parsed = StudioHostedProjectCheckoutResponseSchema.safeParse({ project: {
        projectId, name: latest.project.name, homeComputerId: null, homeState: "unset",
        checkouts: [{ ...ref, runtimeProjectId: projectId, path: folder.path, git: fresh.git }],
        targets: [{ computerId, state: { status: "ready", checkouts: [ref] } }],
      } });
      return parsed.success ? { ok: true as const, value: parsed.data } : unavailable;
    } catch (error) {
      if (isFsError(error, "ENOENT") || isFsError(error, "ENOTDIR") || isFsError(error, "ELOOP")) return changed;
      throw error;
    } finally { activeReads -= 1; }
  };
}
