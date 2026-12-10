import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  FilesRecentRequestSchema,
  FilesRenameRequestSchema,
  FilesTagSetRequestSchema,
  FilesTagsQuerySchema,
} from "@matrix-os/contracts";
import { isDeniedFileApiPath, isLexicallyDeniedFileApiPath, resolveWithinHome } from "../path-security.js";
import { FileTagsLimitError, type FileTagsRecentsRepository } from "./tags-recents-repository.js";

const BODY_LIMIT = 8 * 1024;

/** F-1 Tags and Recent (spec 2787 B3): owner only, flag-gated, validated at the boundary. */
export function registerFileTagsRecentsRoutes(app: Hono, deps: {
  homePath: string;
  repository: FileTagsRecentsRepository;
  ownerOf: (c: Context) => string;
  enabled: () => boolean | Promise<boolean>;
}): void {
  const limit = bodyLimit({ maxSize: BODY_LIMIT, onError: (c) => c.json({ error: "Request body too large" }, 413) });
  const validPath = (path: string) => Boolean(resolveWithinHome(deps.homePath, path)) && !isLexicallyDeniedFileApiPath(deps.homePath, path);
  // Writes check the resolved path too: a link into a private or excluded folder (D9) can't be tagged.
  const writablePath = (path: string) => validPath(path) && !isDeniedFileApiPath(deps.homePath, path);

  async function guarded(c: Context, run: (ownerId: string) => Promise<Response>): Promise<Response> {
    if (!(await deps.enabled())) return c.json({ error: "unavailable" }, 503);
    let ownerId: string;
    try {
      ownerId = deps.ownerOf(c);
    } catch (error: unknown) {
      console.warn("[file-tags] Principal rejected:", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "Unauthorized" }, 401);
    }
    try {
      return await run(ownerId);
    } catch (error: unknown) {
      if (error instanceof FileTagsLimitError) return c.json({ error: "Tag limit reached" }, 409);
      console.error("[file-tags] Request failed:", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "Tags are unavailable" }, 503);
    }
  }

  async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T | null> {
    try {
      const parsed = schema.safeParse(await c.req.json());
      return parsed.success ? parsed.data : null;
    } catch (error: unknown) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
  }

  app.get("/api/files/tags", (c) => guarded(c, async (ownerId) => {
    const dir = c.req.query("dir");
    const tag = c.req.query("tag");
    const query = FilesTagsQuerySchema.safeParse(tag !== undefined ? { tag } : { dir: dir ?? "" });
    if (!query.success) return c.json({ error: "Invalid tags request" }, 400);
    return c.json("tag" in query.data
      ? await deps.repository.filesWithTag(ownerId, query.data.tag)
      : await deps.repository.tagsInDir(ownerId, query.data.dir));
  }));

  app.post("/api/files/tags", limit, (c) => guarded(c, async (ownerId) => {
    const request = await body(c, FilesTagSetRequestSchema);
    if (!request || !writablePath(request.path)) return c.json({ error: "Invalid tag" }, 400);
    await deps.repository.setTag(ownerId, request.path, request.tag, request.on);
    return c.json({ ok: true });
  }));

  app.post("/api/files/tags/move", limit, (c) => guarded(c, async (ownerId) => {
    const request = await body(c, FilesRenameRequestSchema);
    if (!request || !writablePath(request.from) || !writablePath(request.to)) return c.json({ error: "Invalid move" }, 400);
    await deps.repository.moveTags(ownerId, request.from, request.to);
    return c.json({ ok: true });
  }));

  app.get("/api/files/recents", (c) => guarded(c, async (ownerId) => c.json(await deps.repository.recents(ownerId))));

  app.post("/api/files/recents", limit, (c) => guarded(c, async (ownerId) => {
    const request = await body(c, FilesRecentRequestSchema);
    if (!request || !validPath(request.path)) return c.json({ error: "Invalid path" }, 400);
    await deps.repository.recordOpen(ownerId, request.path);
    return c.json({ ok: true });
  }));
}
