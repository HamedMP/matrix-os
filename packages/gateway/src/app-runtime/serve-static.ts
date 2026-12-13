import { constants, createReadStream } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import type { Context } from "hono";
import { join, sep } from "node:path";
import { Readable } from "node:stream";
import { resolveWithinHome } from "../path-security.js";
import { isNotModified } from "../security/document-isolation.js";

const MAX_STATIC_ASSET_BYTES = 25 * 1024 * 1024;
const APP_STATIC_CSP = [
  "default-src 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'self'",
].join("; ");

const TEXT_MIME_TYPES: Record<string, string> = {
  html: "text/html",
  json: "application/json",
  js: "application/javascript",
  mjs: "application/javascript",
  css: "text/css",
  md: "text/markdown",
  txt: "text/plain",
  svg: "image/svg+xml",
  xml: "application/xml",
  wasm: "application/wasm",
};

const BINARY_MIME_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  eot: "application/vnd.ms-fontobject",
  otf: "font/otf",
};

async function lstatOrNull(path: string) {
  try {
    return await lstat(path);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

function isWithinRealPath(baseReal: string, candidateReal: string): boolean {
  return candidateReal === baseReal || candidateReal.startsWith(`${baseReal}${sep}`);
}

function appStaticCorsHeaders(c: Context): Record<string, string> {
  if (c.req.header("origin") !== "null") return {};
  return {
    "Access-Control-Allow-Origin": "null",
    "Access-Control-Allow-Credentials": "true",
    Vary: "Origin",
  };
}

async function resolveEntry(baseDir: string, baseReal: string, path: string) {
  const fullPath = resolveWithinHome(baseDir, path);
  if (fullPath === null) {
    return { status: "forbidden" as const };
  }

  const fileStat = await lstatOrNull(fullPath);
  if (!fileStat) {
    return { status: "missing" as const };
  }
  if (fileStat.isSymbolicLink()) {
    return { status: "forbidden" as const };
  }

  const real = await realpath(fullPath);
  if (!isWithinRealPath(baseReal, real)) {
    return { status: "forbidden" as const };
  }

  return { status: "found" as const, fullPath, fileStat };
}

async function serveFile(
  fullPath: string,
  requestPath: string,
  fileStat: Awaited<ReturnType<typeof lstat>>,
  c: Context,
): Promise<Response> {
  if (fileStat.size > MAX_STATIC_ASSET_BYTES) {
    return c.text("Payload too large", 413);
  }

  const ext = requestPath.split(".").pop()?.toLowerCase() ?? "";
  const contentType = BINARY_MIME_TYPES[ext] ?? TEXT_MIME_TYPES[ext] ?? "application/octet-stream";
  const etag = `"${fileStat.mtimeMs.toString(36)}-${fileStat.size.toString(36)}"`;

  if (isNotModified(c, contentType, etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        ...appStaticCorsHeaders(c),
      },
    });
  }

  const headers: Record<string, string> = {
    "Content-Type": contentType,
    ETag: etag,
    "Content-Security-Policy": APP_STATIC_CSP,
    ...appStaticCorsHeaders(c),
  };
  if (BINARY_MIME_TYPES[ext]) {
    headers["Cache-Control"] = "public, max-age=86400, immutable";
  }

  // The file is open before this returns: what is streamed is the file that was at this path
  // now, whatever is renamed into its place while the response is on its way (a Store update
  // moves a whole app folder). A caller that drops the response cancels its body, which closes it.
  let handle: FileHandle;
  try {
    handle = await open(fullPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") return c.text("Not found", 404);
    throw err;
  }
  // Read from the open file: with `fd` the path is only the stream's name.
  const stream = Readable.toWeb(createReadStream(fullPath, { fd: handle })) as ReadableStream<Uint8Array>;
  return new Response(stream, { status: 200, headers });
}

export async function serveStaticFileWithin(
  baseDir: string,
  requestPath: string,
  c: Context,
  options: { spaFallback?: boolean } = {},
): Promise<Response> {
  let baseReal: string;
  try {
    baseReal = await realpath(baseDir);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return c.text("Not found", 404);
    }
    throw err;
  }

  // SPA fallback: empty path or directory -> index.html
  let filePath = requestPath;
  if (filePath === "" || filePath === "/") {
    filePath = "index.html";
  }

  // Strip leading slash
  if (filePath.startsWith("/")) {
    filePath = filePath.slice(1);
  }

  const entry = await resolveEntry(baseDir, baseReal, filePath);
  if (entry.status === "forbidden") {
    return c.text("Forbidden", 403);
  }

  if (entry.status === "missing") {
    if (options.spaFallback === false) return c.text("Not found", 404);
    // SPA fallback: non-existing paths serve index.html
    const indexEntry = await resolveEntry(baseDir, baseReal, "index.html");
    if (indexEntry.status === "forbidden") {
      return c.text("Forbidden", 403);
    }
    if (indexEntry.status === "found" && indexEntry.fileStat.isFile()) {
      return serveFile(indexEntry.fullPath, "index.html", indexEntry.fileStat, c);
    }
    return c.text("Not found", 404);
  }

  const { fullPath, fileStat } = entry;
  if (fileStat.isDirectory()) {
    const indexEntry = await resolveEntry(baseDir, baseReal, join(filePath, "index.html"));
    if (indexEntry.status === "forbidden") {
      return c.text("Forbidden", 403);
    }
    if (indexEntry.status === "found" && indexEntry.fileStat.isFile()) {
      return serveFile(indexEntry.fullPath, join(filePath, "index.html"), indexEntry.fileStat, c);
    }
    return c.text("Not found", 404);
  }

  if (!fileStat.isFile()) {
    return c.text("Not found", 404);
  }

  return serveFile(fullPath, filePath, fileStat, c);
}
