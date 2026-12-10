import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { exitCodeFor } from "./commands/api.js";
import { formatCliErrorMessage } from "./output.js";

export const folderArg = { type: "positional", required: false, description: "Folder path (defaults to the current directory)" } as const;

export class FolderCommandError extends Error {
  constructor(message: string, readonly code = "invalid_request") {
    super(message);
  }
}

export async function resolveLocalFolder(input: string | undefined): Promise<string> {
  try {
    const path = await realpath(resolve(input ?? "."));
    if (path.length <= 4_096 && (await stat(path)).isDirectory()) return path;
  } catch (error: unknown) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "EACCES" || code === "EPERM") {
      throw new FolderCommandError("The folder is not accessible.");
    }
    if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "EINVAL" && code !== "ERR_INVALID_ARG_VALUE") throw error;
  }
  throw new FolderCommandError("Choose an existing folder.");
}

export function reportFolderCommandError(error: unknown): void {
  const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "request_failed";
  console.error(error instanceof FolderCommandError ? error.message : formatCliErrorMessage(code));
  process.exitCode = exitCodeFor(code);
}
