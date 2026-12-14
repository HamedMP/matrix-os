import { cp, copyFile, lstat, stat } from "node:fs/promises";
import path from "node:path";
import {
  type ComputerId,
  CreateEntryRequest,
  FileRequest,
  ListFilesRequest,
  PathsRequest,
  RenameRequest,
  TargetRequest,
  TransferRequest,
  UploadRequest,
  mimeForName,
  viewerFor,
  WriteTextRequest,
  type FileErrorCode,
  type FileResult,
} from "@mos/contracts";
import { filesChannels } from "@mos/client/host";

import { remoteFiles, type RemoteCall } from "./remote.ts";
import { listFolder, statEntry } from "./entries.ts";
import { isLaunchable } from "./launch.ts";
import { createEntry, duplicateEntry, renameEntry, transferEntries, uploadFile } from "./ops.ts";
import { FileError, fileErrorCode, resolveInsideHome, type Home } from "./paths.ts";
import { entryInside } from "./places.ts";
import { mediaUrlFor } from "./protocol.ts";
import { readText, writeText } from "./text.ts";
import type { SenderEvent } from "./sender.ts";
import type { MediaTokens } from "./tokens.ts";

type Schema<T> = { readonly safeParse: (input: unknown) => { success: true; data: T } | { success: false } };

type Listener = (event: SenderEvent, raw: unknown) => Promise<FileResult<unknown>>;

export type FileIpc = { readonly handle: (channel: string, listener: Listener) => void };

export type FileDeps = {
  readonly remote?: RemoteCall;
  readonly ipc: FileIpc;
  readonly home: Home;
  readonly tokens: MediaTokens;
  readonly isTrusted: (event: SenderEvent) => boolean;
  readonly openPath: (real: string) => Promise<string>;
  readonly platform: NodeJS.Platform;
  readonly trashItem: (real: string) => Promise<void>;
  readonly showItemInFolder: (real: string) => void;
  readonly chooseSaveTarget: (name: string) => Promise<string | null>;
};

const streamable = new Set(["image", "pdf", "audio", "video", "html"]);

const failure = (channel: string, error: unknown): FileErrorCode => {
  const code = fileErrorCode(error);
  if (code !== undefined) return code;
  if (!(error instanceof Error)) throw error;
  console.error(`${channel} failed`, error);
  return "failed";
};

export const registerFileHandlers = (deps: FileDeps) => {
  const { ipc, home, tokens, isTrusted, openPath, platform } = deps;
  const handle = <T extends { computerId?: ComputerId | undefined }>(
    channel: string,
    schema: Schema<T>,
    run: (input: T) => Promise<unknown>,
  ) =>
    ipc.handle(channel, async (event, raw) => {
      if (!isTrusted(event)) return { ok: false, error: "not-allowed" };
      const parsed = schema.safeParse(raw);
      if (!parsed.success) return { ok: false, error: "invalid" };
      try {
        const { computerId, ...params } = parsed.data;
        if (computerId !== undefined) {
          if (!deps.remote) return { ok: false, error: "unavailable" };
          return await remoteFiles(deps, deps.remote, computerId, channel, params);
        }
        return { ok: true, value: await run(parsed.data) };
      } catch (error) {
        return { ok: false, error: failure(channel, error) };
      }
    });

  handle(filesChannels.list, ListFilesRequest, (request) => listFolder(home, request));
  handle(filesChannels.stat, FileRequest, (request) => statEntry(home, request.path));
  handle(filesChannels.readText, FileRequest, (request) => readText(home, request.path));
  handle(filesChannels.writeText, WriteTextRequest, (request) => writeText(home, request));

  handle(filesChannels.mediaUrl, FileRequest, async (request) => {
    const { lexical, real } = await resolveInsideHome(home, request.path);
    if (!(await stat(real)).isFile()) throw new FileError("not-a-file");
    const name = path.basename(lexical);
    const mime = mimeForName(name);
    if (!streamable.has(viewerFor(mime))) throw new FileError("not-allowed");
    const { token, expiresAt } = tokens.issue({ lexical, real, name, mime });
    return { url: mediaUrlFor(token, name), expiresAt: new Date(expiresAt).toISOString() };
  });

  handle(filesChannels.openWithSystem, FileRequest, async (request) => {
    const { real } = await resolveInsideHome(home, request.path);
    const stats = await stat(real);
    if (isLaunchable(path.basename(real), stats.mode, stats.isFile(), platform)) throw new FileError("not-allowed");
    const problem = await openPath(real);
    if (problem !== "") throw new FileError("failed");
    return { opened: true };
  });

  handle(filesChannels.create, CreateEntryRequest, (request) => createEntry(home, request, platform));
  handle(filesChannels.rename, RenameRequest, (request) => renameEntry(home, request, platform));
  handle(filesChannels.transfer, TransferRequest, (request) => transferEntries(home, request));
  handle(filesChannels.duplicate, TargetRequest, (request) => duplicateEntry(home, request.path));
  handle(filesChannels.upload, UploadRequest, (request) => uploadFile(home, request, platform));

  handle(filesChannels.trash, PathsRequest, async (request) => {
    const places = await Promise.all(request.paths.map((input) => entryInside(home, input)));
    for (const place of places) await deps.trashItem(place.real);
    return { trashed: places.length };
  });

  handle(filesChannels.reveal, TargetRequest, async (request) => {
    const place = await entryInside(home, request.path);
    deps.showItemInFolder(place.real);
    return { opened: true };
  });

  handle(filesChannels.download, TargetRequest, async (request) => {
    const { real } = await resolveInsideHome(home, request.path);
    const stats = await lstat(real);
    const target = await deps.chooseSaveTarget(path.basename(real));
    if (target === null) return { saved: false };
    if (stats.isDirectory()) await cp(real, target, { recursive: true, verbatimSymlinks: true });
    else if (stats.isFile()) await copyFile(real, target);
    else throw new FileError("not-allowed");
    return { saved: true };
  });
};
