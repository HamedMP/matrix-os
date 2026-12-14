import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import {
  filesLimits,
  isTextMime,
  mimeForName,
  type FileVersion,
  type ReadTextResult,
  type WriteTextRequest,
  type WriteTextResult,
} from "@mos/contracts";

import { describe } from "./entries.ts";
import { asFileError, FileError, resolveInsideHome, type Home } from "./paths.ts";

const sniffBytes = 8000;

const openRegular = async (real: string) => {
  const before = await stat(real).catch((error: unknown) => {
    throw asFileError(error);
  });
  if (!before.isFile()) throw new FileError("not-a-file");
  const handle = await open(real, constants.O_RDONLY).catch((error: unknown) => {
    throw asFileError(error);
  });
  const stats = await handle.stat();
  if (!stats.isFile() || stats.ino !== before.ino || stats.dev !== before.dev) {
    await handle.close();
    throw new FileError("not-a-file");
  }
  return { handle, stats };
};

const versionOf = (stats: { size: number; mtimeMs: number }): FileVersion => ({
  size: stats.size,
  mtimeMs: stats.mtimeMs,
});

export const readText = async (home: Home, input: string, maxBytes: number = filesLimits.textBytes) => {
  const { lexical, real } = await resolveInsideHome(home, input);
  const { handle, stats } = await openRegular(real);
  try {
    if (stats.size > maxBytes) throw new FileError("too-large");
    const buffer = Buffer.alloc(Math.min(stats.size, maxBytes) + 1);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    if (filled > maxBytes) throw new FileError("too-large");
    const bytes = buffer.subarray(0, filled);
    if (bytes.subarray(0, sniffBytes).includes(0)) throw new FileError("not-text");
    const result: ReadTextResult = {
      entry: await describe(home, lexical),
      text: new TextDecoder("utf-8").decode(bytes),
      version: versionOf(stats),
    };
    return result;
  } finally {
    await handle.close();
  }
};

const sameVersion = (stats: { size: number; mtimeMs: number }, expected: FileVersion) =>
  stats.size === expected.size && stats.mtimeMs === expected.mtimeMs;

export const writeText = async (home: Home, request: WriteTextRequest): Promise<WriteTextResult> => {
  const { lexical, real } = await resolveInsideHome(home, request.path);
  const name = path.basename(real);
  if (!isTextMime(mimeForName(name))) throw new FileError("not-text");
  const bytes = Buffer.from(request.text, "utf8");
  if (bytes.length > filesLimits.textBytes) throw new FileError("too-large");
  const current = await stat(real);
  if (!current.isFile()) throw new FileError("not-a-file");
  if (!sameVersion(current, request.expected)) throw new FileError("conflict");
  const temp = path.join(path.dirname(real), `.${name.slice(0, 180)}.${randomBytes(6).toString("hex")}.mos-tmp`);
  const handle = await open(temp, "wx", current.mode & 0o777);
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (!sameVersion(await stat(real), request.expected)) throw new FileError("conflict");
    await rename(temp, real);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return { entry: await describe(home, lexical), version: versionOf(await stat(real)) };
};
