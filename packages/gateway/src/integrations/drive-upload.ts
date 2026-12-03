import { randomBytes } from "node:crypto";

/** Use only after the Drive upload schema has validated metadata and the bounded UTF-8 body. */
export function buildDriveMultipart(params: Record<string, unknown>) {
  const boundary = `matrix_${randomBytes(24).toString("hex")}`;
  const metadata = JSON.stringify({ name: params.name, ...(params.folderId ? { parents: [params.folderId] } : {}) });
  const content = String(params.content);
  if (content.includes(boundary) || metadata.includes(boundary)) throw new Error("Drive upload unavailable");
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${params.mimeType ?? "text/plain"}\r\n\r\n${content}\r\n--${boundary}--\r\n`;
  return { body, contentType: `multipart/related; boundary=${boundary}` };
}
