import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, rename, stat, unlink } from "node:fs/promises";
import { basename, dirname, extname, posix } from "node:path";
import { Readable } from "node:stream";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { getMimeType } from "./file-utils.js";
import {
  resolveExistingFileApiPath,
  resolveWritableFileApiPath,
  isDeniedFileApiMutationPath,
} from "./path-security.js";
import { createFileDownloadStream, parseByteRange, type FileDownloadStreamOptions } from "./file-download-stream.js";
import { isDirectChatAttachmentPath } from "./chat/attachment-cleanup.js";
import { lstatOrNull } from "./app-files/paths.js";
import { OwnerFileLockBusyError, withOwnerFilePublishLock } from "./owner-file-mutations.js";
import { ownerFileServedPolicy, storeQuarantinedFileResponse, storeServedFilePolicy } from "./store/served-content.js";

const FILE_BLOB_BODY_LIMIT = 10 * 1024 * 1024;
const FILE_BLOB_ETAG = /^"[0-9a-f]{64}"$/;
const FILE_BLOB_CACHE_CONTROL = "private, no-store, no-transform";

function blobRevision(info: BigIntStats): string {
  const identity = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
  return '"' + createHash("sha256").update(identity).digest("hex") + '"';
}

const BoolQuerySchema = z
  .enum(["true", "false"])
  .optional()
  .transform((value) => value === "true");

const BlobQuerySchema = z.object({
  path: z.string().trim().min(1).max(4096),
  filename: z.string()
    .min(1)
    .max(255)
    .regex(/^[^/\0]+$/)
    .refine((value) => value !== "." && value !== "..")
    .optional(),
  download: BoolQuerySchema,
  force: BoolQuerySchema,
  secret: BoolQuerySchema,
});

export interface FileBlobRouteDeps {
  homePath: string;
  downloadOptions?: FileDownloadStreamOptions;
  withProjectFileAdmission?: (
    c: Context,
    paths: readonly string[],
    operation: () => Promise<Response>,
  ) => Promise<Response>;
}

function invalidPath(c: Context) {
  return c.json({ error: "invalid_path" }, 400);
}

async function safeUnlink(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (err: unknown) {
    if (
      err instanceof Error &&
      "code" in err &&
      (err as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      return;
    }
    throw err;
  }
}

export function createFileBlobRoutes(deps: FileBlobRouteDeps): Hono {
  const app = new Hono();
  const download = createFileDownloadStream(deps.homePath, deps.downloadOptions);
  const putBodyLimit = bodyLimit({
    maxSize: FILE_BLOB_BODY_LIMIT,
    onError: (c) => c.json({ error: "payload_too_large" }, 413),
  });
  const deleteBodyLimit = bodyLimit({
    maxSize: 1_024,
    onError: (c) => c.json({ error: "payload_too_large" }, 413),
  });

  function parseQuery(c: Context) {
    const parsed = BlobQuerySchema.safeParse({
      path: c.req.query("path"),
      download: c.req.query("download"),
      filename: c.req.query("filename"),
      force: c.req.query("force"),
      secret: c.req.query("secret"),
    });
    return parsed.success ? parsed.data : null;
  }

  /** A download is already inert (an attachment of bytes); a quarantined Store app's code is still refused. */
  async function downloadFile(c: Context, path: string): Promise<Response> {
    const resolved = resolveExistingFileApiPath(deps.homePath, path);
    if (resolved && (await storeServedFilePolicy(deps.homePath, resolved))?.blocked) return storeQuarantinedFileResponse();
    return download(c, path);
  }

  app.get("/blob", async (c) => {
    const parsed = parseQuery(c);
    if (!parsed) return invalidPath(c);

    const resolved = resolveExistingFileApiPath(deps.homePath, parsed.path);
    if (!resolved) return c.json({ error: "not_found" }, 404);

    // Markup is returned inert; Matrix Store code is refused when its listing is quarantined.
    const store = await ownerFileServedPolicy(deps.homePath, resolved, getMimeType(extname(basename(resolved))));
    if (store?.blocked) return storeQuarantinedFileResponse();
    const handle = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await handle.stat({ bigint: true });
      if (!before.isFile()) return c.json({ error: "not_file" }, 400);
      if (before.size > BigInt(FILE_BLOB_BODY_LIMIT)) return c.json({ error: "payload_too_large" }, 413);

      const body = Buffer.alloc(Number(before.size) + 1);
      let total = 0;
      while (total < body.length) {
        const { bytesRead } = await handle.read(body, total, body.length - total, total);
        if (bytesRead === 0) break;
        total += bytesRead;
      }
      const revision = blobRevision(before);
      if (BigInt(total) !== before.size || blobRevision(await handle.stat({ bigint: true })) !== revision) {
        return c.json({ error: "file_changed" }, 409);
      }
      return c.body(body.subarray(0, total), 200, {
        "Content-Type": getMimeType(extname(basename(resolved))),
        "Content-Length": String(total),
        "Cache-Control": FILE_BLOB_CACHE_CONTROL,
        ETag: revision,
        ...(store ? store.headers : {}),
      });
    } finally {
      await handle.close();
    }
  });

  app.on("HEAD", "/media", async (c) => {
    const parsed = parseQuery(c);
    if (!parsed) return invalidPath(c);
    if (parsed.download) return downloadFile(c, parsed.path);
    const resolved = resolveExistingFileApiPath(deps.homePath, parsed.path);
    if (!resolved) return c.json({ error: "not_found" }, 404);
    const info = await stat(resolved);
    if (!info.isFile()) return c.json({ error: "not_file" }, 400);
    const store = await ownerFileServedPolicy(deps.homePath, resolved, getMimeType(extname(basename(resolved))));
    if (store?.blocked) return storeQuarantinedFileResponse();
    return new Response(null, { headers: { "Content-Length": String(info.size), "Content-Type": getMimeType(extname(basename(resolved))), "Cache-Control": "private, no-store", ...(store ? store.headers : {}) } });
  });

  app.get("/media", async (c) => {
    const parsed = parseQuery(c);
    if (!parsed) return invalidPath(c);
    if (parsed.download) return downloadFile(c, parsed.path);

    const resolved = resolveExistingFileApiPath(deps.homePath, parsed.path);
    if (!resolved) return c.json({ error: "not_found" }, 404);

    const stats = await stat(resolved);
    if (!stats.isFile()) return c.json({ error: "not_file" }, 400);
    const store = await ownerFileServedPolicy(deps.homePath, resolved, getMimeType(extname(basename(resolved))));
    if (store?.blocked) return storeQuarantinedFileResponse();

    const rangeHeader = c.req.header("range");
    const range = rangeHeader ? parseByteRange(rangeHeader, stats.size) : null;
    if (rangeHeader && !range) {
      return c.body(null, 416, {
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes */${stats.size}`,
        "Cache-Control": "private, no-store",
      });
    }

    const start = range?.start ?? 0;
    const end = range?.end ?? Math.max(0, stats.size - 1);
    const contentLength = stats.size === 0 ? 0 : end - start + 1;
    const nodeStream = createReadStream(resolved, range ? { start, end } : undefined);
    const body = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
    const headers: Record<string, string> = {
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      "Content-Length": String(contentLength),
      "Content-Type": getMimeType(extname(basename(resolved))),
    };
    if (range) headers["Content-Range"] = `bytes ${start}-${end}/${stats.size}`;
    if (store) Object.assign(headers, store.headers);
    return new Response(body, { status: range ? 206 : 200, headers });
  });

  app.put("/blob", putBodyLimit, async (c) => {
    const parsed = parseQuery(c);
    if (!parsed) return invalidPath(c);

    const expectedRevision = c.req.header("if-match");
    if (expectedRevision !== undefined && (!FILE_BLOB_ETAG.test(expectedRevision) || parsed.force || parsed.filename)) {
      return c.json({ error: "invalid_file_revision" }, 400);
    }
    const conflict = () => c.json({ error: "file_changed" }, 412);
    let destinationPath = parsed.path;
    let resolved = resolveWritableFileApiPath(deps.homePath, destinationPath);
    if (!resolved) return invalidPath(c);

    try {
      const existing = await lstat(resolved);
      if (existing.isDirectory()) {
        if (expectedRevision !== undefined) return conflict();
        if (!parsed.filename) return c.json({ error: "not_file" }, 400);
        destinationPath = posix.join(destinationPath, parsed.filename);
        resolved = resolveWritableFileApiPath(deps.homePath, destinationPath);
        if (!resolved) return invalidPath(c);
      }
    } catch (err: unknown) {
      if (
        !(err instanceof Error) ||
        !("code" in err) ||
        (err as NodeJS.ErrnoException).code !== "ENOENT"
      ) {
        throw err;
      }
      if (parsed.path.endsWith("/") && parsed.filename) {
        destinationPath = posix.join(parsed.path, parsed.filename);
        resolved = resolveWritableFileApiPath(deps.homePath, destinationPath);
        if (!resolved) return invalidPath(c);
      }
    }

    if (!resolved || isDeniedFileApiMutationPath(deps.homePath, destinationPath)) return invalidPath(c);
    const uploadPath = resolved;
    const operation = async (): Promise<Response> => {
      const body = Buffer.from(await c.req.arrayBuffer());
      const parent = dirname(uploadPath);
      const tmpPath = `${uploadPath}.matrix-upload-${randomUUID()}.tmp`;

      try {
        if (expectedRevision === undefined) await mkdir(parent, { recursive: true, mode: 0o700 });
        const temp = await open(tmpPath, "wx", 0o600);
        let published = false;
        try {
          await temp.writeFile(body);
          return await withOwnerFilePublishLock(deps.homePath, uploadPath, async lock => {
            if (resolveWritableFileApiPath(deps.homePath, destinationPath) !== uploadPath
              || isDeniedFileApiMutationPath(deps.homePath, destinationPath)) return invalidPath(c);
            const current = await lstatOrNull(uploadPath, true);
            if (expectedRevision !== undefined) {
              if (!current?.isFile() || blobRevision(current) !== expectedRevision) return conflict();
            } else {
              if (current?.isDirectory()) return c.json({ error: "not_file" }, 400);
              if (current && !parsed.force) return c.json({ error: "file_exists" }, 409);
            }
            // Keep the staged bytes private until the lock confirms the target's current mode.
            const mode = current?.isFile() ? Number(current.mode) & (parsed.secret ? 0o600 : 0o777)
              : parsed.secret ? 0o600 : 0o644;
            await temp.chmod(mode & ~process.umask());
            await lock.assertHeld();
            await rename(tmpPath, uploadPath);
            published = true;
            const written = await temp.stat({ bigint: true });
            return c.json({ ok: true, path: destinationPath, size: body.byteLength }, 200, {
              "Cache-Control": FILE_BLOB_CACHE_CONTROL,
              ETag: blobRevision(written),
            });
          });
        } finally {
          try { await temp.close(); }
          finally { if (!published) await safeUnlink(tmpPath); }
        }
      } catch (err: unknown) {
        if (err instanceof OwnerFileLockBusyError) return c.json({ error: "file_service_unavailable" }, 503);
        if (isMissingFileError(err)) return expectedRevision === undefined ? invalidPath(c) : conflict();
        console.error("[file-blob] upload failed:", err instanceof Error ? err.message : String(err));
        return c.json({ error: "write_failed" }, 500);
      }
    };
    return deps.withProjectFileAdmission
      ? deps.withProjectFileAdmission(c, [destinationPath], operation)
      : operation();
  });

  app.delete("/blob", deleteBodyLimit, async (c) => {
    await c.req.arrayBuffer();
    const parsed = parseQuery(c);
    if (!parsed || parsed.filename || parsed.force || parsed.secret || !isDirectChatAttachmentPath(parsed.path)) {
      return invalidPath(c);
    }
    const lexicalPath = resolveWritableFileApiPath(deps.homePath, parsed.path);
    if (!lexicalPath) return invalidPath(c);

    const operation = async (): Promise<Response> => {
      try {
        const info = await lstat(lexicalPath);
        if (!info.isFile() || info.isSymbolicLink()) return invalidPath(c);
        const resolved = resolveExistingFileApiPath(deps.homePath, parsed.path);
        if (!resolved) return invalidPath(c);
        await unlink(resolved);
        return c.json({ ok: true, path: parsed.path, deleted: true });
      } catch (err: unknown) {
        if (isMissingFileError(err)) {
          return c.json({ ok: true, path: parsed.path, deleted: false });
        }
        console.error("[file-blob] temporary attachment deletion failed");
        return c.json({ error: "delete_failed" }, 500);
      }
    };
    return deps.withProjectFileAdmission
      ? deps.withProjectFileAdmission(c, [parsed.path], operation)
      : operation();
  });

  return app;
}

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error
    && "code" in error
    && (error as NodeJS.ErrnoException).code === "ENOENT";
}
