import type {
  CreateEntryRequest,
  EntriesResult,
  FileEntry,
  FileRequest,
  FileResult,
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
  readonly create: (request: CreateEntryRequest) => Promise<FileResult<FileEntry>>;
  readonly rename: (request: RenameRequest) => Promise<FileResult<FileEntry>>;
  readonly trash: (request: PathsRequest) => Promise<FileResult<TrashResult>>;
  readonly transfer: (request: TransferRequest) => Promise<FileResult<EntriesResult>>;
  readonly duplicate: (request: TargetRequest) => Promise<FileResult<FileEntry>>;
  readonly reveal: (request: TargetRequest) => Promise<FileResult<OpenedResult>>;
  readonly upload: (request: UploadRequest) => Promise<FileResult<FileEntry>>;
  readonly download: (request: TargetRequest) => Promise<FileResult<SavedResult>>;
};

export const filesChannels = {
  list: "files:list",
  stat: "files:stat",
  readText: "files:read-text",
  writeText: "files:write-text",
  mediaUrl: "files:media-url",
  openWithSystem: "files:open-with-system",
  create: "files:create",
  rename: "files:rename",
  trash: "files:trash",
  transfer: "files:transfer",
  duplicate: "files:duplicate",
  reveal: "files:reveal",
  upload: "files:upload",
  download: "files:download",
} as const;

export type FilesMethod = keyof typeof filesChannels;

export type DesktopFilesBridge = { readonly [method in FilesMethod]: (request: unknown) => Promise<unknown> };
