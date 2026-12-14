import { writeFile } from "node:fs/promises";
import path from "node:path";
import { filesChannels } from "@mos/client/host";
import {
  filesLimits,
  FileEntry,
  FileVersion,
  ListFilesResult,
  TrashResult,
  UploadRequest,
  WriteTextRequest,
  TargetRequest,
  fileResult,
  isTextMime,
  mimeForName,
  viewerFor,
  type ComputerId,
  type FileResult,
} from "@mos/contracts";
import { z } from "zod";

import type { FileDeps } from "./handlers.ts";
import { mediaUrlFor } from "./protocol.ts";
import type { FileMessage } from "./remote-port.ts";

export type RemoteCall = (
  computerId: ComputerId,
  method: z.infer<typeof FileMessage>["method"],
  params: unknown,
) => Promise<unknown>;

const maxBytes = filesLimits.remoteBytes;
const entry = FileEntry.omit({ modifiedAt: true, mime: true })
  .extend({ mtimeMs: z.int().min(0).max(253402300799999) })
  .transform(({ mtimeMs, ...item }) => ({
    ...item,
    modifiedAt: new Date(mtimeMs).toISOString(),
    ...(item.kind === "file" ? { mime: mimeForName(item.name) } : {}),
  }));
const listing = ListFilesResult.extend({ folder: entry, entries: z.array(entry).max(5000) });
const content = z.object({
  entry,
  version: FileVersion,
  bytes: z
    .string()
    .max(2 * maxBytes)
    .regex(/^[0-9a-f]*$/)
    .refine((value) => value.length % 2 === 0),
});
const tooLarge = { ok: false, error: "too-large" } as const;
const unavailable = { ok: false, error: "unavailable" } as const;

export const remoteFiles = async (
  deps: FileDeps,
  remote: RemoteCall,
  id: ComputerId,
  channel: string,
  params: unknown,
): Promise<FileResult<unknown>> => {
  const call = async <T extends z.ZodType>(method: Parameters<RemoteCall>[1], schema: T, input: unknown = params) => {
    if (Buffer.byteLength(JSON.stringify(input)) > 1000 * 1024) return tooLarge;
    const parsed = fileResult(schema).safeParse(await remote(id, method, input));
    return parsed.success ? parsed.data : ({ ok: false, error: "failed" } as const);
  };
  switch (channel) {
    case filesChannels.list:
      return call("list", listing);
    case filesChannels.stat:
      return call("stat", entry);
    case filesChannels.create:
      return call("create", entry);
    case filesChannels.rename:
      return call("rename", entry);
    case filesChannels.duplicate:
      return call("duplicate", entry);
    case filesChannels.trash:
      return call("trash", TrashResult);
    case filesChannels.transfer:
      return call("transfer", z.object({ entries: z.array(entry).max(32) }));
    case filesChannels.upload: {
      const { bytes, ...other } = UploadRequest.parse(params);
      if (bytes.byteLength > maxBytes) return tooLarge;
      return call("upload", entry, { ...other, bytes: Buffer.from(bytes).toString("hex") });
    }
    case filesChannels.writeText: {
      const { text, ...other } = WriteTextRequest.parse(params);
      if (!isTextMime(mimeForName(path.posix.basename(other.path)))) return { ok: false, error: "not-text" };
      if (Buffer.byteLength(text) > maxBytes) return tooLarge;
      return call("write", z.object({ entry, version: FileVersion }), {
        ...other,
        bytes: Buffer.from(text).toString("hex"),
      });
    }
    case filesChannels.readText:
    case filesChannels.mediaUrl:
    case filesChannels.download: {
      const name = path.posix.basename(TargetRequest.parse(params).path);
      const read = channel === filesChannels.readText;
      const result = await call(read ? "read" : "download", content);
      if (!result.ok) return result;
      const { entry: item, version } = result.value;
      const bytes = Buffer.from(result.value.bytes, "hex");
      if (bytes.length !== version.size || item.name !== name || item.kind !== "file")
        return { ok: false, error: "failed" };
      if (read) return { ok: true, value: { entry: item, version, text: bytes.toString("utf8") } };
      if (channel === filesChannels.mediaUrl) {
        const mime = mimeForName(name);
        if (!["image", "pdf", "video", "audio", "html"].includes(viewerFor(mime)))
          return { ok: false, error: "not-allowed" };
        const { token, expiresAt } = deps.tokens.issue({ bytes: new Uint8Array(bytes), mime, name });
        return { ok: true, value: { url: mediaUrlFor(token, name), expiresAt: new Date(expiresAt).toISOString() } };
      }
      const target = await deps.chooseSaveTarget(name);
      if (target !== null) {
        try {
          await writeFile(target, bytes, { flag: "wx", mode: 0o600 });
        } catch (error) {
          if (error instanceof Error && "code" in error && error.code === "EEXIST")
            return { ok: false, error: "exists" };
          throw error;
        }
      }
      return { ok: true, value: { saved: target !== null } };
    }
    default:
      return unavailable;
  }
};
