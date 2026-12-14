import {
  CreateEntryRequest,
  EntriesResult,
  FileEntry,
  FileErrorCode,
  FileRequest,
  ListFilesRequest,
  ListFilesResult,
  MediaUrlResult,
  OpenedResult,
  PathsRequest,
  ReadTextResult,
  RenameRequest,
  SavedResult,
  TargetRequest,
  TransferRequest,
  TrashResult,
  UploadRequest,
  WriteTextRequest,
  WriteTextResult,
  type FileResult,
} from "@mos/contracts";

import type { DesktopFilesBridge, FilesMethod, FilesPort } from "./port.ts";

type Schema<T> = {
  readonly safeParse: (input: unknown) => { success: true; data: T } | { success: false };
};

const field = (raw: unknown, key: string): unknown =>
  typeof raw === "object" && raw !== null && key in raw ? Reflect.get(raw, key) : undefined;

export const parseFileResult = <T>(raw: unknown, value: Schema<T>): FileResult<T> => {
  const ok = field(raw, "ok");
  if (ok === true) {
    const parsed = value.safeParse(field(raw, "value"));
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: "failed" };
  }
  const error = FileErrorCode.safeParse(field(raw, "error"));
  return { ok: false, error: ok === false && error.success ? error.data : "failed" };
};

const remote = (input: unknown) =>
  typeof input === "object" && input !== null && Reflect.get(input, "computerId") !== undefined;

const call =
  <Input, Request, Value>(
    bridge: DesktopFilesBridge,
    method: FilesMethod,
    request: Schema<Request>,
    value: Schema<Value>,
  ) =>
  async (input: Input): Promise<FileResult<Value>> => {
    const parsed = request.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" };
    const routesByComputer = method === "list" || (method === "create" && field(parsed.data, "kind") === "folder");
    if (!routesByComputer && remote(parsed.data)) return { ok: false, error: "unavailable" };
    try {
      return parseFileResult(await bridge[method](parsed.data), value);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      console.error(`files: ${method} failed`, error.message);
      return { ok: false, error: "failed" };
    }
  };

export const createDesktopFiles = (bridge: DesktopFilesBridge): FilesPort => ({
  availability: "available",
  list: call(bridge, "list", ListFilesRequest, ListFilesResult),
  stat: call(bridge, "stat", FileRequest, FileEntry),
  readText: call(bridge, "readText", FileRequest, ReadTextResult),
  writeText: call(bridge, "writeText", WriteTextRequest, WriteTextResult),
  mediaUrl: call(bridge, "mediaUrl", FileRequest, MediaUrlResult),
  openWithSystem: call(bridge, "openWithSystem", FileRequest, OpenedResult),
  create: call(bridge, "create", CreateEntryRequest, FileEntry),
  rename: call(bridge, "rename", RenameRequest, FileEntry),
  trash: call(bridge, "trash", PathsRequest, TrashResult),
  transfer: call(bridge, "transfer", TransferRequest, EntriesResult),
  duplicate: call(bridge, "duplicate", TargetRequest, FileEntry),
  reveal: call(bridge, "reveal", TargetRequest, OpenedResult),
  upload: call(bridge, "upload", UploadRequest, FileEntry),
  download: call(bridge, "download", TargetRequest, SavedResult),
});
