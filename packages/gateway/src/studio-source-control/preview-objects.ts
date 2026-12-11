import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { inflate } from "node:zlib";
import { GalleryFileTooLargeError, isFsError, type PinnedDirectory } from "../app-gallery/pinned-directory.js";
import { SourceControlError } from "./errors.js";
import { readPreviewFile } from "./preview-repository.js";
import { runBounded } from "./run-bounded.js";

const COMMIT_BYTES = 64 * 1024;
const TREE_BYTES = 512 * 1024;
const MAX_TREE_DEPTH = 32;
const MAX_PACKS = 16;
const MAX_PACK_ENTRIES = 256;
const MAX_INDEX_BYTES = 32 * 1024 * 1024;
const PACK_INDEX = /^pack-([a-f0-9]{40}|[a-f0-9]{64})\.idx$/;
const TREE_MODE = /^(?:40000|100644|100755|120000|160000)$/;
const inflateObject = promisify(inflate);
type ObjectType = "commit" | "tree" | "blob";
type ReadObject = (type: ObjectType, id: string, limit: number) => Promise<Buffer>;
type TreeEntry = { mode: string; id: string };

async function openPackFile(directory: PinnedDirectory, name: string, sizeLimit?: number): Promise<FileHandle> {
  const file = await directory.openFile(name, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw new SourceControlError("unavailable");
    if (sizeLimit !== undefined && stat.size > sizeLimit) throw new SourceControlError("too_large");
    return file;
  } catch (error: unknown) {
    await file.close();
    throw error;
  }
}

async function exposePacks(
  objects: PinnedDirectory, dest: string, hashLength: number, handles: FileHandle[], signal: AbortSignal,
): Promise<void> {
  const source = await objects.child("pack");
  try {
    const entries = await source.entries();
    let seen = 0;
    for await (const entry of entries) {
      signal.throwIfAborted();
      if (++seen > MAX_PACK_ENTRIES) throw new SourceControlError("too_large");
      const packId = PACK_INDEX.exec(entry.name)?.[1];
      if (packId?.length !== hashLength) continue;
      if (handles.length >= MAX_PACKS * 2) throw new SourceControlError("too_large");
      const index = await openPackFile(source, entry.name, MAX_INDEX_BYTES);
      handles.push(index);
      const packName = `pack-${packId}.pack`;
      const pack = await openPackFile(source, packName);
      handles.push(pack);
      // Link only to regular files already opened with O_NOFOLLOW. Git can
      // reopen these inodes while the handles live, even if a path is replaced.
      await symlink(`/proc/${process.pid}/fd/${index.fd}`, join(dest, entry.name));
      await symlink(`/proc/${process.pid}/fd/${pack.fd}`, join(dest, packName));
    }
  } finally {
    await source.close();
  }
}

async function openPackedStore(gitCommand: string, objects: PinnedDirectory, head: string, signal: AbortSignal) {
  const scratch = await mkdtemp(join(tmpdir(), "studio-git-preview-"));
  const handles: FileHandle[] = [];
  const close = async () => {
    try { await rm(scratch, { recursive: true, force: true }); }
    finally { await Promise.all(handles.map((file) => file.close())); }
  };
  try {
    const pack = join(scratch, "objects", "pack");
    await mkdir(pack, { recursive: true });
    await mkdir(join(scratch, "refs"));
    await writeFile(join(scratch, "HEAD"), `${head}\n`);
    if (head.length === 64) {
      await writeFile(join(scratch, "config"), "[core]\n\trepositoryformatversion = 1\n[extensions]\n\tobjectFormat = sha256\n");
    }
    // Nothing from objects/info, including alternates, enters this namespace.
    await exposePacks(objects, pack, head.length, handles, signal);
    if (handles.length === 0) throw new SourceControlError("unavailable");
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      LC_ALL: "C",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_ALLOW_PROTOCOL: "",
      GIT_NO_LAZY_FETCH: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_OPTIONAL_LOCKS: "0",
    };
    const read: ReadObject = async (type, id, limit) => {
      const args = ["--no-replace-objects", `--git-dir=${scratch}`, "cat-file"];
      const options = { rawStdout: true as const, signal, timeoutMs: 3_000 };
      const size = await runBounded(gitCommand, [...args, "-s", id], scratch, env, { ...options, maxBytes: 32 });
      const sizeText = size.stdout.toString("latin1");
      if (size.code !== 0 || size.truncated || !/^\d+\n$/.test(sizeText)) {
        throw new SourceControlError("unavailable");
      }
      if (Number(sizeText) > limit) throw new SourceControlError("too_large");
      const result = await runBounded(gitCommand, [...args, type, id], scratch, env, { ...options, maxBytes: limit });
      if (result.truncated) throw new SourceControlError("too_large");
      if (result.code !== 0) throw new SourceControlError("unavailable");
      return result.stdout;
    };
    return { read, close };
  } catch (error: unknown) {
    await close();
    throw error;
  }
}

async function readLooseObject(objects: PinnedDirectory, type: ObjectType, id: string, limit: number): Promise<Buffer | null> {
  try {
    const compressed = await readPreviewFile(objects, [id.slice(0, 2), id.slice(2)], limit + 1024);
    if (compressed === null) return null;
    const object = await inflateObject(compressed, { maxOutputLength: limit + 64 });
    const headerEnd = object.indexOf(0);
    if (headerEnd < 0) throw new SourceControlError("unavailable");
    const contents = object.subarray(headerEnd + 1);
    if (contents.length > limit) throw new SourceControlError("too_large");
    if (!object.subarray(0, headerEnd).equals(Buffer.from(`${type} ${contents.length}`))) {
      throw new SourceControlError("unavailable");
    }
    return contents;
  } catch (error: unknown) {
    if (error instanceof GalleryFileTooLargeError || isFsError(error, "ERR_BUFFER_TOO_LARGE")) {
      throw new SourceControlError("too_large");
    }
    throw error;
  }
}

function findTreeEntry(tree: Buffer, segment: string, hashBytes: number): TreeEntry | null {
  const target = Buffer.from(segment);
  let match: TreeEntry | null = null;
  let offset = 0;
  while (offset < tree.length) {
    const modeEnd = tree.indexOf(32, offset);
    if (modeEnd - offset < 5 || modeEnd - offset > 6) throw new SourceControlError("unavailable");
    const mode = tree.toString("latin1", offset, modeEnd);
    const nameEnd = tree.indexOf(0, modeEnd + 1);
    if (!TREE_MODE.test(mode) || nameEnd <= modeEnd + 1 || nameEnd + 1 + hashBytes > tree.length) {
      throw new SourceControlError("unavailable");
    }
    offset = nameEnd + 1 + hashBytes;
    if (tree.subarray(modeEnd + 1, nameEnd).equals(target)) {
      if (match) throw new SourceControlError("unavailable");
      match = { mode, id: tree.toString("hex", nameEnd + 1, offset) };
    }
  }
  return match;
}

export async function readHeadBlob(
  gitCommand: string, objects: PinnedDirectory, head: string, segments: readonly string[], blobLimit: number, signal: AbortSignal,
): Promise<Buffer | null> {
  if (segments.length > MAX_TREE_DEPTH) throw new SourceControlError("too_large");
  const hash = head.length === 64 ? "sha256" : "sha1";
  let packed: Awaited<ReturnType<typeof openPackedStore>> | undefined;
  const read: ReadObject = async (type, id, limit) => {
    signal.throwIfAborted();
    let contents = await readLooseObject(objects, type, id, limit);
    if (contents === null) {
      packed ??= await openPackedStore(gitCommand, objects, head, signal);
      contents = await packed.read(type, id, limit);
    }
    const digest = createHash(hash).update(`${type} ${contents.length}\0`).update(contents).digest("hex");
    if (digest !== id) throw new SourceControlError("unavailable");
    return contents;
  };

  try {
    const commit = await read("commit", head, COMMIT_BYTES);
    const firstLineEnd = commit.indexOf(10);
    if (firstLineEnd !== 5 + head.length) throw new SourceControlError("unavailable");
    const root = /^tree ([a-f0-9]+)$/.exec(commit.toString("latin1", 0, firstLineEnd))?.[1];
    if (!root) throw new SourceControlError("unavailable");
    let id = root;
    for (const [index, segment] of segments.entries()) {
      const tree = await read("tree", id, TREE_BYTES);
      const entry = findTreeEntry(tree, segment, head.length / 2);
      if (!entry) return null;
      id = entry.id;
      if (index < segments.length - 1) {
        if (entry.mode !== "40000") return null;
      } else if (entry.mode !== "100644" && entry.mode !== "100755") {
        throw new SourceControlError("unavailable");
      }
    }
    return await read("blob", id, blobLimit);
  } finally {
    await packed?.close();
  }
}
