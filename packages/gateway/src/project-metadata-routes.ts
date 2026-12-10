import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { registerProjectFolderRoutes } from "./project-folder-routes.js";
import type { OwnerScope } from "./state-ops.js";
import { createProjectFilesLocationService, createProjectMetadataService, ProjectFilesLocationQuerySchema, ProjectMetadataPatchSchema, ProjectMetadataSlugSchema } from "./project-metadata.js";

type Admission = <T>(input: {
  ownerScope: OwnerScope;
  projectSlug: string;
  kind: "write" | "run";
  operation(projectId?: string): Promise<T>;
}) => Promise<{ ok: true; value: T } | { ok: false; status: number; body: { error: unknown } }>;

export function registerProjectMetadataRoutes(app: Hono, options: {
  filesLocation: ReturnType<typeof createProjectFilesLocationService>;
  update: ReturnType<typeof createProjectMetadataService>;
  getOwnerScope(c: Context): OwnerScope;
  principalError(c: Context, error: unknown): Response;
  admit: Admission;
}) {
  app.get("/api/projects/:slug/files-location", async c => {
    let ownerScope: OwnerScope;
    try { ownerScope = options.getOwnerScope(c); }
    catch (error: unknown) { return options.principalError(c, error); }
    const slug = ProjectMetadataSlugSchema.safeParse(c.req.param("slug"));
    const query = ProjectFilesLocationQuerySchema.safeParse(c.req.query());
    if (!slug.success || !query.success) {
      return c.json({ error: { code: "invalid_request", message: "Project file reference is invalid" } }, 400);
    }
    if (query.data.projectId) c.header("Cache-Control", "no-store");
    const result = await options.filesLocation(slug.data, ownerScope, query.data);
    if (!result.ok) return c.json({ error: result.error }, result.status as ContentfulStatusCode);
    return c.json({ path: result.path });
  });

  app.patch("/api/projects/:slug", bodyLimit({ maxSize: 64 * 1024 }), async c => {
    let ownerScope: OwnerScope;
    try { ownerScope = options.getOwnerScope(c); }
    catch (error: unknown) { return options.principalError(c, error); }
    const slug = ProjectMetadataSlugSchema.safeParse(c.req.param("slug"));
    let raw: unknown;
    try { raw = await c.req.json(); }
    catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
      return c.json({ error: { code: "invalid_request", message: "Project update is invalid" } }, 400);
    }
    const patch = ProjectMetadataPatchSchema.safeParse(raw);
    if (!slug.success || !patch.success) return c.json({ error: { code: "invalid_request", message: "Project update is invalid" } }, 400);
    const admitted = await options.admit({
      ownerScope,
      projectSlug: slug.data,
      kind: "write",
      operation: projectId => options.update(slug.data, ownerScope, patch.data, projectId),
    });
    if (!admitted.ok) return c.json(admitted.body, admitted.status as ContentfulStatusCode);
    const result = admitted.value;
    if (!result.ok) return c.json({ error: result.error }, result.status as ContentfulStatusCode);
    return c.json({ project: result.project });
  });
}

/** Bind both folder-first and existing project metadata on the gateway. */
export function registerWorkspaceProjectMetadataRoutes(
  app: Hono,
  options: Parameters<typeof registerProjectFolderRoutes>[1] & { homePath: string; admit: Admission },
) {
  registerProjectFolderRoutes(app, options);
  registerProjectMetadataRoutes(app, {
    filesLocation: createProjectFilesLocationService({ homePath: options.homePath, projectManager: options.manager }),
    update: createProjectMetadataService({ homePath: options.homePath, projectManager: options.manager }),
    getOwnerScope: options.getOwnerScope, principalError: options.principalError, admit: options.admit,
  });
}
