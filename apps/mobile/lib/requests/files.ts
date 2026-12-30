import { z } from "zod/v4";

import {
  buildGatewayRequestUrl,
  fetchAuthenticatedJson,
  AuthenticatedRequestError,
  resolveRequestToken,
  type RequestToken,
} from "@/lib/requests/http";

export const FILES_UNAVAILABLE_ERROR = "Files unavailable. Try again.";
const CREATE_FOLDER_ERROR = "Could not create folder. Try again.";
const CREATE_FILE_ERROR = "Could not create file. Try again.";
const MAX_FILE_NAME_LENGTH = 512;
const MAX_NEW_ENTRY_NAME_LENGTH = 255;
const MAX_FILE_PATH_LENGTH = 4_096;
const MAX_FILE_ENTRIES = 5_000;
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);

const FileEntrySchema = z.object({
  name: z.string().min(1).max(MAX_FILE_NAME_LENGTH),
  type: z.enum(["file", "directory"]),
  size: z.number().nonnegative().optional(),
  gitStatus: z.string().max(64).nullable(),
  changedCount: z.number().int().nonnegative().optional(),
  modified: z.string().max(64).optional(),
  created: z.string().max(64).optional(),
  mime: z.string().max(128).optional(),
  children: z.number().int().nonnegative().optional(),
});

const FileListResponseSchema = z.object({
  path: z.string().max(MAX_FILE_PATH_LENGTH),
  entries: z.array(FileEntrySchema).max(MAX_FILE_ENTRIES),
});

const FileMutationResponseSchema = z.object({
  ok: z.literal(true),
  path: z.string().max(MAX_FILE_PATH_LENGTH).optional(),
});

export type FileEntry = z.infer<typeof FileEntrySchema>;
export type FileListResponse = z.infer<typeof FileListResponseSchema>;

export function fetchFileList(
  clerkToken: RequestToken,
  computerGatewayUrl: string,
  path: string,
): Promise<FileListResponse> {
  const safePath = normalizeFilePath(path);
  if (safePath === null) return Promise.reject(new Error(FILES_UNAVAILABLE_ERROR));

  let url: string;
  try {
    url = buildGatewayRequestUrl(computerGatewayUrl, "/api/files/list", { path: safePath });
  } catch {
    return Promise.reject(new Error(FILES_UNAVAILABLE_ERROR));
  }

  return fetchAuthenticatedJson({
    url,
    token: clerkToken,
    schema: FileListResponseSchema,
    errorMessage: FILES_UNAVAILABLE_ERROR,
  });
}

export function isValidNewFileEntryName(value: string): boolean {
  return value.length > 0
    && value.length <= MAX_NEW_ENTRY_NAME_LENGTH
    && value === value.trim()
    && value !== "."
    && value !== ".."
    && !/[\/\u0000-\u001F\u007F]/u.test(value);
}

export function createFolder(
  clerkToken: RequestToken,
  computerGatewayUrl: string,
  parentPath: string,
  name: string,
): Promise<void> {
  return createFileEntry(
    clerkToken,
    computerGatewayUrl,
    parentPath,
    name,
    "directory",
  );
}

export function createFile(
  clerkToken: RequestToken,
  computerGatewayUrl: string,
  parentPath: string,
  name: string,
): Promise<void> {
  return createFileEntry(clerkToken, computerGatewayUrl, parentPath, name, "file");
}

/** The path without empty and `.` parts, or null when it is too long or goes up. */
export function normalizeFilePath(path: string): string | null {
  if (path.length > MAX_FILE_PATH_LENGTH || path.includes("\0")) return null;
  const segments = path.split("/").filter((segment) => segment && segment !== ".");
  if (segments.some((segment) => segment === "..")) return null;
  return segments.join("/");
}

async function createFileEntry(
  clerkToken: RequestToken,
  computerGatewayUrl: string,
  parentPath: string,
  name: string,
  type: "directory" | "file",
): Promise<void> {
  const errorMessage = type === "directory" ? CREATE_FOLDER_ERROR : CREATE_FILE_ERROR;
  const safeParentPath = normalizeFilePath(parentPath);
  if (safeParentPath === null || !isValidNewFileEntryName(name)) {
    throw new Error(errorMessage);
  }
  const path = safeParentPath ? `${safeParentPath}/${name}` : name;

  let url: string;
  try {
    url = buildGatewayRequestUrl(
      computerGatewayUrl,
      type === "directory" ? "/api/files/mkdir" : "/api/files/touch",
    );
  } catch {
    throw new Error(errorMessage);
  }

  await fetchAuthenticatedJson({
    url,
    token: clerkToken,
    schema: FileMutationResponseSchema,
    errorMessage,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  });
}

/** Why a file or folder was not read. An error without an answer's status means that the computer did not answer. */
export type FileReadFailure = "missing" | "refused" | "no-answer";

export function fileReadFailure(error: unknown): FileReadFailure {
  const status = error instanceof AuthenticatedRequestError ? error.status : undefined;
  // The gateway lists a folder that is not there as an invalid path.
  if (status === 400 || status === 404) return "missing";
  return status !== undefined && status < 500 ? "refused" : "no-answer";
}

/** Where the computer serves a file in the home as it is, for the native image view. */
export function servedFileUrl(computerGatewayUrl: string, path: string): string {
  return buildGatewayRequestUrl(computerGatewayUrl, `/files/${path.split("/").map(encodeURIComponent).join("/")}`);
}

/** A photo for the native image view, which reads it and sends the authorization itself. */
export async function fetchPhotoSource(
  clerkToken: RequestToken,
  computerGatewayUrl: string,
  path: string,
): Promise<{ uri: string; authorization: string }> {
  const safePath = normalizeFilePath(path);
  if (!safePath || !isImagePath(safePath)) throw new Error(FILES_UNAVAILABLE_ERROR);
  const uri = servedFileUrl(computerGatewayUrl, safePath);
  return { uri, authorization: `Bearer ${await resolveRequestToken(clerkToken, FILES_UNAVAILABLE_ERROR)}` };
}

/** The file's name ends like an image the app can show. */
export function isImagePath(path: string): boolean {
  const name = path.split("/").at(-1) ?? "";
  const extension = name.includes(".") ? name.split(".").at(-1)?.toLowerCase() : "";
  return extension ? IMAGE_EXTENSIONS.has(extension) : false;
}
