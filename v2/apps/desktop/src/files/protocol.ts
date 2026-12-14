import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";

import { fileErrorCode, realPathInside, type Home } from "./paths.ts";
import { parseRange } from "./range.ts";
import type { MediaTokens } from "./tokens.ts";

export const mediaScheme = "mos-file";
export const mediaHost = "media";

const htmlPolicy =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:";
const svgPolicy = "sandbox; default-src 'none'; style-src 'unsafe-inline'";

const empty = (status: number, headers: Record<string, string> = {}) =>
  new Response(null, { status, headers: { "Cache-Control": "no-store", ...headers } });

export const mediaUrlFor = (token: string, name: string) =>
  `${mediaScheme}://${mediaHost}/${token}/${encodeURIComponent(name)}`;

const contentHeaders = (mime: string | undefined, name: string): Record<string, string> => {
  const headers: Record<string, string> = {
    "Content-Type": mime ?? "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
  };
  if (mime === "text/html") headers["Content-Security-Policy"] = htmlPolicy;
  if (mime === "image/svg+xml") headers["Content-Security-Policy"] = svgPolicy;
  return headers;
};

export const serveMedia = async (request: Request, tokens: MediaTokens, home: Home): Promise<Response> => {
  if (request.method !== "GET" && request.method !== "HEAD") return empty(405);
  const url = new URL(request.url);
  if (url.host !== mediaHost) return empty(404);
  const token = url.pathname.split("/")[1] ?? "";
  const grant = tokens.use(token);
  if (!grant) return empty(404);
  if ("bytes" in grant) {
    const headers = contentHeaders(grant.mime, grant.name);
    const size = grant.bytes.length;
    const range = parseRange(request.headers.get("range"), size);
    if (range === "unsatisfiable") return empty(416, { "Content-Range": `bytes */${size}` });
    if (range) headers["Content-Range"] = `bytes ${range.start}-${range.end}/${size}`;
    const bytes = grant.bytes.slice(range?.start, range ? range.end + 1 : undefined);
    headers["Content-Length"] = String(bytes.length);
    return new Response(request.method === "HEAD" ? null : bytes, { status: range ? 206 : 200, headers });
  }
  let real: string;
  try {
    real = await realPathInside(home, grant.lexical);
  } catch (error) {
    if (fileErrorCode(error) === undefined) throw error;
    return empty(404);
  }
  if (real !== grant.real) return empty(404);
  const before = await stat(real);
  if (!before.isFile()) return empty(404);
  const handle = await open(real, constants.O_RDONLY);
  const stats = await handle.stat();
  if (!stats.isFile() || stats.ino !== before.ino || stats.dev !== before.dev) {
    await handle.close();
    return empty(404);
  }
  const headers = contentHeaders(grant.mime, grant.name);
  const range = parseRange(request.headers.get("range"), stats.size);
  if (range === "unsatisfiable") {
    await handle.close();
    return empty(416, { "Content-Range": `bytes */${stats.size}` });
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? stats.size - 1;
  const length = stats.size === 0 ? 0 : end - start + 1;
  const status = range ? 206 : 200;
  const sized = {
    ...headers,
    "Content-Length": String(length),
    ...(range ? { "Content-Range": `bytes ${start}-${end}/${stats.size}` } : {}),
  };
  if (request.method === "HEAD" || length === 0) {
    await handle.close();
    return new Response(null, { status, headers: sized });
  }
  const stream = handle.createReadStream({ start, end, autoClose: true, highWaterMark: 256 * 1024 });
  const chunks: AsyncIterator<Uint8Array> = stream[Symbol.asyncIterator]();
  const body = new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      const next = await chunks.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel: () => {
      stream.destroy();
    },
  });
  return new Response(body, { status, headers: sized });
};
