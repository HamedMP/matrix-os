import type {
  FileEntry,
  FileRequest,
  FileResult,
  ListFilesRequest,
  ListFilesResult,
  MediaUrlResult,
  OpenedResult,
  ReadTextResult,
  WriteTextRequest,
  WriteTextResult,
} from "@mos/contracts";

export type FilesAvailability = "available" | "unavailable";

export type FilesPort = {
  readonly availability: FilesAvailability;
  readonly list: (request: ListFilesRequest) => Promise<FileResult<ListFilesResult>>;
  readonly stat: (request: FileRequest) => Promise<FileResult<FileEntry>>;
  readonly readText: (request: FileRequest) => Promise<FileResult<ReadTextResult>>;
  readonly writeText: (request: WriteTextRequest) => Promise<FileResult<WriteTextResult>>;
  readonly mediaUrl: (request: FileRequest) => Promise<FileResult<MediaUrlResult>>;
  readonly openWithSystem: (request: FileRequest) => Promise<FileResult<OpenedResult>>;
};

export const filesChannels = {
  list: "files:list",
  stat: "files:stat",
  readText: "files:read-text",
  writeText: "files:write-text",
  mediaUrl: "files:media-url",
  openWithSystem: "files:open-with-system",
} as const;

export type FilesMethod = keyof typeof filesChannels;

export type DesktopFilesBridge = { readonly [method in FilesMethod]: (request: unknown) => Promise<unknown> };
