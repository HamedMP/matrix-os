/**
 * `files.list` and `files.read` (spec 2797 → Operations to add), backed by the
 * bridge file reads in `app-files/`, which resolve every path with
 * `resolveWithinHome`, refuse symlinks and denied subtrees, and read through
 * one no-follow descriptor. `files.read` returns text only: the first 256 KB
 * of a file that holds no NUL byte.
 */
import { APP_OS_FILE_TEXT_LIMIT, type AppOsInput } from "@matrix-os/contracts/app-os";
import { AppFileError } from "../../app-files/errors.js";
import { listAppFiles, readAppFile } from "../../app-files/read-ops.js";
import { OpError, type CallHandler } from "./types.js";

export interface FilesPort {
  list(dir: string, limit: number): ReturnType<typeof listAppFiles>;
  read(path: string): ReturnType<typeof readAppFile>;
}

export function filesFromHome(homePath: string): FilesPort {
  return {
    list: (dir, limit) => listAppFiles(homePath, dir, limit),
    read: (path) => readAppFile(homePath, path),
  };
}

const DEFAULT_LIMIT = 100;

function mapped(error: unknown): never {
  if (!(error instanceof AppFileError)) throw error;
  if (error.code === "not_found") throw new OpError("not_found");
  if (error.code === "forbidden") throw new OpError("denied");
  if (error.code === "too_large") throw new OpError("too_large");
  if (error.code === "invalid_request") throw new OpError("invalid_request");
  throw new OpError("unavailable");
}

export function filesOperations(port: FilesPort | undefined): Record<string, CallHandler> {
  const files = (): FilesPort => {
    if (!port) throw new OpError("unavailable");
    return port;
  };
  return {
    "files.list": {
      kind: "call",
      run: async (input: AppOsInput<"files.list">) => {
        try {
          const listed = await files().list(input.dir, input.limit ?? DEFAULT_LIMIT);
          return listed.entries.map(({ name, path, kind, size, modifiedAt }) => ({ name, path, kind, size, modifiedAt }));
        } catch (error) {
          return mapped(error);
        }
      },
    },
    "files.read": {
      kind: "call",
      run: async (input: AppOsInput<"files.read">) => {
        let file: Awaited<ReturnType<FilesPort["read"]>>;
        try {
          file = await files().read(input.path);
        } catch (error) {
          return mapped(error);
        }
        const bytes = Buffer.from(file.contentBase64, "base64");
        const head = bytes.subarray(0, APP_OS_FILE_TEXT_LIMIT);
        if (head.includes(0)) throw new OpError("invalid_request");
        // A cut through a multi-byte character decodes to U+FFFD, never to invalid text.
        return {
          path: file.path,
          text: head.toString("utf8").slice(0, APP_OS_FILE_TEXT_LIMIT),
          size: file.size,
          mimeType: file.mimeType.slice(0, 120),
          truncated: bytes.length > APP_OS_FILE_TEXT_LIMIT,
        };
      },
    },
  };
}
