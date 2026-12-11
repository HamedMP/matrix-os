import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod/v4";
import { CHAT_EXPECTED_TARGET_HEADER, ProjectFolderTargetPathSchema, parseChatExpectedTargetHeader } from "@matrix-os/contracts";
import { StudioProjectIdSchema } from "@matrix-os/contracts/studio";
import { processRuntimeIdentity } from "./chat/expected-target.js";
import { DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY, getOptionalRequestPrincipal, isInteractiveOwnerPrincipal } from "./request-principal.js";
import type { createProjectFolders } from "./project-folders.js";
import type { createProjectManager } from "./project-manager.js";
import { StudioProjectDiscoverySchema, type createStudioProjectDiscovery } from "./studio-project-discovery.js";
import { createHostedStudioProjectCheckoutReader } from "./studio-hosted-project-checkout.js";
import type { OwnerScope } from "./state-ops.js";

const FolderPath = z.union([z.literal(""), ProjectFolderTargetPathSchema]);
const Target = z.strictObject({ path: FolderPath });
const MetadataRequest = Target.extend({ repo: z.literal("link-v1").optional() });
const Clone = z.strictObject({
  url: z.string().min(1).max(2048), parentFolder: FolderPath, name: z.string().min(1).max(128),
  clientRequestId: z.string().min(5).max(132).regex(/^req_[A-Za-z0-9_-]+$/),
});
const limit = bodyLimit({
  maxSize: 16 * 1024,
  onError: c => error(c, 413, "invalid_request", "Folder request is too large"),
});

function error(c: Context, status: ContentfulStatusCode, code: string, message: string) {
  return c.json({ error: { code, message } }, status);
}

async function readJson(c: Context): Promise<unknown> {
  try { return await c.req.json(); }
  catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

export function refuseUnverifiedProjectFolderTarget(c: Context, ownerScope: OwnerScope, runtimeOwnerId?: string): Response | null {
  const principal = getOptionalRequestPrincipal(c);
  if (!principal || runtimeOwnerId !== principal.userId || ownerScope.type !== "user" ||
      ownerScope.id !== principal.userId || !isInteractiveOwnerPrincipal(c, principal)) {
    return error(c, 403, "forbidden", "Only the computer owner can access its folders");
  }
  const expected = parseChatExpectedTargetHeader(c.req.header(CHAT_EXPECTED_TARGET_HEADER));
  if (expected.status !== "present") return error(c, 400, "invalid_request", "The computer target is required");
  const actual = processRuntimeIdentity();
  if (!actual.machineId) return error(c, 503, "unavailable", "The computer identity is unavailable");
  const { ownerId, machineId, runtimeSlot } = expected.target;
  if (ownerId !== ownerScope.id || machineId !== actual.machineId || runtimeSlot !== actual.runtimeSlot) {
    return error(c, 409, "target_changed", "This computer changed. Reopen the folder and try again");
  }
  return null;
}

export function registerProjectFolderRoutes(app: Hono, options: {
  homePath: string;
  manager: ReturnType<typeof createProjectManager>;
  folders: ReturnType<typeof createProjectFolders>;
  getOwnerScope(c: Context): OwnerScope;
  principalError(c: Context, error: unknown): Response;
  runtimeOwnerId?: string;
  discoverProjects: ReturnType<typeof createStudioProjectDiscovery>;
}) {
  const readCheckout = createHostedStudioProjectCheckoutReader(options);
  async function ownerRequest(c: Context, operation: (ownerScope: OwnerScope) => Promise<Response>): Promise<Response> {
    c.header("Cache-Control", "no-store");
    let ownerScope: OwnerScope;
    try { ownerScope = options.getOwnerScope(c); }
    catch (error) { return options.principalError(c, error); }
    if (c.get(DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY as never) === true ||
        (options.runtimeOwnerId && (ownerScope.type !== "user" || ownerScope.id !== options.runtimeOwnerId))) {
      return error(c, 403, "forbidden", "This folder belongs to the computer owner");
    }
    try { return await operation(ownerScope); }
    catch (cause) {
      console.warn("[project-folder-routes] Request failed", (cause as Error).name);
      return error(c, 503, "unavailable", "Folder metadata is unavailable");
    }
  }

  app.get("/api/projects/folder-metadata", c => ownerRequest(c, async ownerScope => {
    const parsed = MetadataRequest.safeParse(c.req.query());
    if (!parsed.success) return error(c, 400, "invalid_request", "Folder reference is invalid");
    if (parsed.data.repo && !options.runtimeOwnerId) return error(c, 403, "forbidden", "This folder belongs to the computer owner");
    const result = await options.manager.readFolderMetadata({ path: parsed.data.path, ownerScope, includeLinkRepo: parsed.data.repo === "link-v1" });
    if (!result.ok) return c.json({ error: result.error }, result.status);
    const { path, hasMetadata, projectId, projectSlug, tabs, repoKey } = result;
    return c.json({ path, hasMetadata, projectId, projectSlug, tabs, ...(repoKey !== undefined ? { repoKey } : {}) });
  }));

  app.post("/api/projects/folder-target", limit, c => ownerRequest(c, async ownerScope => {
    const parsed = Target.safeParse(await readJson(c));
    if (!parsed.success) return error(c, 400, "invalid_request", "Folder reference is invalid");
    const result = await options.manager.ensureFolderProject({ ...parsed.data, ownerScope });
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ path: result.path, projectId: result.project.id, projectSlug: result.project.slug });
  }));

  app.post("/api/projects/folder-open", limit, c => ownerRequest(c, async ownerScope => {
    const refused = refuseUnverifiedProjectFolderTarget(c, ownerScope, options.runtimeOwnerId);
    if (refused) return refused;
    const parsed = Target.safeParse(await readJson(c));
    if (!parsed.success) return error(c, 400, "invalid_request", "Folder reference is invalid");
    const result = await options.manager.ensureFolderProject({ ...parsed.data, ownerScope, requireExactPath: true });
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ path: result.path, projectId: result.project.id, projectSlug: result.project.slug });
  }));

  app.get("/api/projects/:projectId/studio-checkout", c => ownerRequest(c, async ownerScope => {
    const refused = refuseUnverifiedProjectFolderTarget(c, ownerScope, options.runtimeOwnerId);
    if (refused) return refused;
    const projectId = StudioProjectIdSchema.safeParse(c.req.param("projectId"));
    if (!projectId.success) return error(c, 400, "invalid_request", "Project reference is invalid");
    const { runtimeSlot } = processRuntimeIdentity();
    const result = await readCheckout(projectId.data, `computer:${runtimeSlot}`, ownerScope, c.req.raw.signal);
    const retired = refuseUnverifiedProjectFolderTarget(c, ownerScope, options.runtimeOwnerId);
    if (retired) return retired;
    if (!result.ok) return c.json({ error: result.error }, result.status as ContentfulStatusCode);
    return c.json(result.value);
  }));

  app.post("/api/projects/terminal-discovery", limit, c => ownerRequest(c, async ownerScope => {
    const refused = refuseUnverifiedProjectFolderTarget(c, ownerScope, options.runtimeOwnerId);
    if (refused) return refused;
    const parsed = StudioProjectDiscoverySchema.safeParse(await readJson(c));
    if (!parsed.success) return error(c, 400, "invalid_request", "Terminal references are invalid");
    return c.json({ projects: await options.discoverProjects(parsed.data.terminals, ownerScope, c.req.raw.signal) });
  }));

  app.post("/api/projects/clone-folder", limit, c => ownerRequest(c, async ownerScope => {
    const parsed = Clone.safeParse(await readJson(c));
    if (!parsed.success) return error(c, 400, "invalid_request", "Clone request is invalid");
    const result = await options.folders.cloneFolder({ ...parsed.data, ownerScope }, options.manager.cloneRepositoryToFolder);
    if (!result.ok) return c.json({ error: result.error }, result.status as ContentfulStatusCode);
    return c.json({ folder: result.path }, result.status === 200 ? 200 : 201);
  }));
}
