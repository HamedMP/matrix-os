import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { studioOwnerTargetError } from "./chat/expected-target.js";
import type { ResolveFolderProject } from "./project-folder-metadata.js";
import { getOptionalRequestPrincipal } from "./request-principal.js";
import type { OwnerScope } from "./state-ops.js";

const FolderOpen = z.strictObject({
  path: z.string().min(1).max(4_096).refine(path =>
    !path.startsWith("/") && !path.includes("\\") && !/[\u0000-\u001f\u007f]/.test(path) && !path.split("/").includes("..")),
});

const invalid = { error: { code: "invalid_request", message: "Folder reference is invalid" } };
const forbidden = { error: { code: "forbidden", message: "Only the computer owner can access its folders" } };
const unavailable = { error: { code: "unavailable", message: "Folder project is unavailable" } };
const changed = { error: { code: "target_changed", message: "This computer changed. Reopen the folder and try again" } };

export function refuseUnverifiedProjectFolderTarget(c: Context, ownerScope: OwnerScope, runtimeOwnerId?: string): Response | null {
  const principal = getOptionalRequestPrincipal(c);
  if (!principal || ownerScope.type !== "user" || ownerScope.id !== principal.userId) return c.json(forbidden, 403);
  switch (studioOwnerTargetError(c, principal, runtimeOwnerId)) {
    case "invalid_request": return c.json(invalid, 400);
    case "forbidden": return c.json(forbidden, 403);
    case "unavailable": return c.json(unavailable, 503);
    case "conflict": return c.json(changed, 409);
    case null: return null;
  }
}

export function registerProjectFolderOpenRoute(app: Hono, options: {
  runtimeOwnerId?: string;
  openFolder: ResolveFolderProject;
  getOwnerScope(c: Context): OwnerScope;
  principalError(c: Context, error: unknown): Response;
}) {
  const limit = bodyLimit({ maxSize: 16 * 1024, onError: c => c.json(invalid, 413) });
  app.post("/api/projects/folder-open", limit, async c => {
    c.header("Cache-Control", "no-store");
    let ownerScope: OwnerScope;
    try { ownerScope = options.getOwnerScope(c); }
    catch (error) { return options.principalError(c, error); }
    const refused = refuseUnverifiedProjectFolderTarget(c, ownerScope, options.runtimeOwnerId);
    if (refused) return refused;
    let input: unknown;
    try { input = await c.req.json(); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return c.json(invalid, 400);
    }
    const parsed = FolderOpen.safeParse(input);
    if (!parsed.success) return c.json(invalid, 400);
    const beforeOpen = refuseUnverifiedProjectFolderTarget(c, ownerScope, options.runtimeOwnerId);
    if (beforeOpen) return beforeOpen;
    try {
      if (c.req.raw.signal.aborted) return c.json(changed, 409);
      const result = await options.openFolder({ ...parsed.data, ownerScope, requireExactPath: true });
      const retired = refuseUnverifiedProjectFolderTarget(c, ownerScope, options.runtimeOwnerId);
      if (retired) return retired;
      if (c.req.raw.signal.aborted) return c.json(changed, 409);
      if (!result.ok) return c.json({ error: result.error }, result.status);
      return c.json({ path: result.path, projectId: result.project.id, projectSlug: result.project.slug });
    } catch (error) {
      console.warn("[project-folder-open] Registration unavailable", error instanceof Error ? error.name : "UnknownError");
      return c.json(unavailable, 503);
    }
  });
}
