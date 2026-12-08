import { extname, relative } from "node:path";
import { createHash } from "node:crypto";
import { APP_FILE_MAX_BYTES, type AppFileReadReply } from "@matrix-os/contracts/app-files";
import type { FileVersionsResponse } from "@matrix-os/contracts";
import { getMimeType } from "../file-utils.js";
import { createFileVersions, FileVersionsError, VERSION_READ_MAX_BYTES } from "../files/versions.js";
import { AppFileError } from "./errors.js";
import { appFileHomeLocation, resolveExistingAppFilePath } from "./paths.js";

/**
 * `files.versions.list|read` on the app file bridge (WS-10 Compare, spec 2787
 * F-6). The path goes through the same resolver as `files.read` (no symlinks,
 * no protected paths, must exist), and a version is read with the same 10 MiB
 * cap. The owner REST routes and this bridge share one versions service.
 */

function mapError(error: unknown): never {
  if (error instanceof FileVersionsError) {
    if (error.code === "invalid_path") throw new AppFileError("forbidden", "versions path");
    if (error.code === "not_found" || error.code === "no_history") throw new AppFileError("not_found", `versions ${error.code}`);
    if (error.code === "too_large") throw new AppFileError("too_large");
    throw new AppFileError("unavailable", "versions");
  }
  throw error;
}

async function checkedRelativePath(configuredHome: string, path: string): Promise<{ home: string; relativePath: string }> {
  const home = await appFileHomeLocation(configuredHome);
  const target = await resolveExistingAppFilePath(home, path);
  return { home, relativePath: relative(home, target) };
}

export async function listAppFileVersions(configuredHome: string, path: string, limit = 20): Promise<FileVersionsResponse> {
  const { home, relativePath } = await checkedRelativePath(configuredHome, path);
  try {
    // Apps see the current path's own history only; an earlier name may be outside their policy.
    const result = await createFileVersions(home, { followRenames: false }).list(relativePath, limit);
    return { ...result, path };
  } catch (error: unknown) {
    return mapError(error);
  }
}

export async function readAppFileVersion(configuredHome: string, path: string, commit: string): Promise<AppFileReadReply> {
  const { home, relativePath } = await checkedRelativePath(configuredHome, path);
  let content: Buffer;
  try {
    content = await createFileVersions(home, { followRenames: false }).read(relativePath, commit);
  } catch (error: unknown) {
    return mapError(error);
  }
  if (content.byteLength > Math.min(APP_FILE_MAX_BYTES, VERSION_READ_MAX_BYTES)) throw new AppFileError("too_large");
  return {
    path,
    contentBase64: content.toString("base64"),
    size: content.byteLength,
    // A historic version is immutable: its identity is the content hash, never the live file's version.
    version: `h1.${createHash("sha256").update(content).digest("hex").slice(0, 40)}`,
    mimeType: getMimeType(extname(path) || ".bin"),
  };
}
