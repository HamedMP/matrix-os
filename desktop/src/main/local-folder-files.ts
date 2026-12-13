import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { StudioFolderBrowserErrorCode } from "@matrix-os/contracts/studio";

const MAX_GIT_METADATA = 2048;

export class LocalFolderReadError extends Error {
  constructor(readonly code: StudioFolderBrowserErrorCode) { super(code); }
}

export function fileIdentity(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.birthtimeNs}:${info.ctimeNs}:${info.mtimeNs}`;
}

/** Use kernel file identities to retire reads and cursors after replacement or changes to the listing. */
export async function observeLocalDirectory(root: string, path: string, signal: AbortSignal) {
  let directory = root;
  const identity: string[] = [];
  const physical: string[] = [];
  for (const segment of ["", ...(path ? path.split("/") : [])]) {
    signal.throwIfAborted();
    directory = join(directory, segment);
    const info = await lstat(directory, { bigint: true });
    if (info.isSymbolicLink()) throw new LocalFolderReadError("invalid_path");
    if (!info.isDirectory()) throw new LocalFolderReadError("not_directory");
    identity.push(fileIdentity(info));
    physical.push(`${info.dev}:${info.ino}:${info.birthtimeNs}`);
  }
  if (await realpath(directory) !== directory) throw new LocalFolderReadError("invalid_path");
  return { directory, path, identity: identity.join("/"), physical: physical.at(-1)!, lineage: physical.join("/"), file: identity.at(-1)! };
}

export async function readLocalGitMetadata(root: string, parent: Awaited<ReturnType<typeof observeLocalDirectory>>, name: string, signal: AbortSignal): Promise<string | null> {
  const path = join(parent.directory, name);
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.size === 0n || before.size > BigInt(MAX_GIT_METADATA)) return null;
  const identity = fileIdentity(before);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat({ bigint: true });
    // O_NOFOLLOW checks only HEAD itself. Bind the open handle to the file and to the verified parent chain before reading.
    const currentParent = await observeLocalDirectory(root, parent.path, signal);
    if (!info.isFile() || info.nlink !== 1n || fileIdentity(info) !== identity || currentParent.identity !== parent.identity) return null;
    const buffer = Buffer.alloc(Number(info.size) + 1);
    const { bytesRead } = await file.read(buffer);
    const finalParent = await observeLocalDirectory(root, parent.path, signal);
    const finalFile = await lstat(path, { bigint: true });
    if (bytesRead !== Number(info.size) || finalParent.identity !== parent.identity || fileIdentity(finalFile) !== identity) return null;
    try { return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytesRead)).trimEnd(); }
    catch (error: unknown) {
      if (error instanceof TypeError) return null;
      throw error;
    }
  } finally { await file.close(); }
}
