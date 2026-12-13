import { createHash } from "node:crypto";
import { StudioHostedProjectCheckoutResponseSchema, StudioProjectIdSchema, type StudioProjectId } from "@matrix-os/contracts/studio";
import type { Context, Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { isFsError } from "./app-gallery/pinned-directory.js";
import { processRuntimeIdentity } from "./chat/expected-target.js";
import { refuseUnverifiedProjectFolderTarget } from "./project-folder-open-routes.js";
import { canonicalProjectFolder } from "./project-folder-path.js";
import type { createProjectManager, ProjectConfig } from "./project-manager.js";
import type { OwnerScope } from "./state-ops.js";
import { observeHostedCheckoutMetadata } from "./studio-hosted-checkout-metadata.js";

const MAX_ACTIVE_READS = 8;
const missing = { ok: false, status: 404, error: { code: "not_found", message: "Project checkout was not found" } } as const;
const changed = { ok: false, status: 409, error: { code: "target_changed", message: "Project checkout changed. Reopen it and try again" } } as const;
const unavailable = { ok: false, status: 503, error: { code: "unavailable", message: "Project checkout is unavailable" } } as const;

type HostedCheckoutReaderOptions = {
  homePath: string;
  manager: Pick<ReturnType<typeof createProjectManager>, "getProjectById" | "getProject" | "resolveProjectWorkingDirectory">;
};

function createHostedStudioProjectCheckoutReader(options: HostedCheckoutReaderOptions) {
  let activeReads = 0;
  const { homePath, manager } = options;
  async function folderFor(project: ProjectConfig) {
    const directory = await manager.resolveProjectWorkingDirectory(project);
    return directory ? canonicalProjectFolder(homePath, directory) : null;
  }
  return async (projectId: StudioProjectId, runtimeSlot: string, ownerScope: OwnerScope, signal: AbortSignal) => {
    if (activeReads >= MAX_ACTIVE_READS) return unavailable;
    activeReads += 1;
    try {
      signal.throwIfAborted();
      const current = await manager.getProjectById(ownerScope, projectId);
      if (!current.ok) return current;
      if (current.project.folderRuntimeSlot !== undefined && current.project.folderRuntimeSlot !== runtimeSlot) return missing;
      const folder = await folderFor(current.project);
      if (!folder) return missing;
      const observation = await observeHostedCheckoutMetadata(folder.home, folder.directory, signal);
      if (!observation) return unavailable;

      const freshFolder = await folderFor(current.project);
      if (freshFolder?.directory !== folder.directory || freshFolder.home !== folder.home) return changed;
      const fresh = await observeHostedCheckoutMetadata(freshFolder.home, freshFolder.directory, signal);
      if (fresh?.identity !== observation.identity || fresh.markerIdentity !== observation.markerIdentity) return changed;
      // Archiving keeps the checkout on disk. Check the registry again after the final metadata read.
      const latest = await manager.getProject(current.project.slug, ownerScope);
      if (!latest.ok || latest.project.id !== projectId || latest.project.localPath !== current.project.localPath
        || latest.project.folderRuntimeSlot !== current.project.folderRuntimeSlot) return changed;
      signal.throwIfAborted();

      const computerId = `computer:${runtimeSlot}`;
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

export function registerHostedStudioProjectCheckoutRoute(app: Hono, options: HostedCheckoutReaderOptions & {
  runtimeOwnerId?: string;
  getOwnerScope(c: Context): OwnerScope;
  principalError(c: Context, error: unknown): Response;
}): void {
  const readCheckout = createHostedStudioProjectCheckoutReader(options);
  app.get("/api/projects/:projectId/studio-checkout", async c => {
    c.header("Cache-Control", "no-store");
    let ownerScope: OwnerScope;
    try { ownerScope = options.getOwnerScope(c); }
    catch (error: unknown) { return options.principalError(c, error); }
    const refused = refuseUnverifiedProjectFolderTarget(c, ownerScope, options.runtimeOwnerId);
    if (refused) return refused;
    const projectId = StudioProjectIdSchema.safeParse(c.req.param("projectId"));
    if (!projectId.success) return c.json({ error: { code: "invalid_request", message: "Project reference is invalid" } }, 400);
    try {
      const { signal } = c.req.raw;
      if (signal.aborted) return c.json({ error: changed.error }, changed.status);
      const { runtimeSlot } = processRuntimeIdentity();
      const result = await readCheckout(projectId.data, runtimeSlot, ownerScope, signal);
      const retired = refuseUnverifiedProjectFolderTarget(c, ownerScope, options.runtimeOwnerId);
      if (retired) return retired;
      if (signal.aborted) return c.json({ error: changed.error }, changed.status);
      if (!result.ok) return c.json({ error: result.error }, result.status as ContentfulStatusCode);
      return c.json(result.value);
    } catch (error: unknown) {
      if (c.req.raw.signal.aborted) return c.json({ error: changed.error }, changed.status);
      console.warn("[studio-hosted-checkout] read unavailable", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: unavailable.error }, unavailable.status);
    }
  });
}
