import { lstat } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { isFsError, isSupportedGalleryComponent, pinDirectory, type PinnedDirectory } from "../app-gallery/pinned-directory.js";
import { SourceControlError } from "./errors.js";

const POINTER_BYTES = 4 * 1024;
const PACKED_REFS_BYTES = 256 * 1024;
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** Reads only a regular, single-link file under the pinned root. */
export async function readPreviewFile(root: PinnedDirectory, segments: readonly string[], maxBytes: number): Promise<Buffer | null> {
  let directory = root;
  try {
    for (const segment of segments.slice(0, -1)) {
      const previous = directory;
      directory = await previous.child(segment);
      if (previous !== root) await previous.close();
    }
    return await directory.readFile(segments.at(-1)!, maxBytes, { singleLink: true });
  } catch (error: unknown) {
    if (isFsError(error, "ENOENT")) return null;
    throw error;
  } finally {
    if (directory !== root) await directory.close();
  }
}

async function exists(directory: PinnedDirectory, name: string): Promise<boolean> {
  try {
    await lstat(`${directory.path}/${name}`);
    return true;
  } catch (error: unknown) {
    if (isFsError(error, "ENOENT")) return false;
    throw error;
  }
}

async function ensureLocalObjectStore(objects: PinnedDirectory): Promise<void> {
  let info: PinnedDirectory;
  try {
    info = await objects.child("info");
  } catch (error: unknown) {
    if (isFsError(error, "ENOENT")) return;
    throw error;
  }
  try {
    if (await exists(info, "alternates") || await exists(info, "http-alternates")) {
      throw new SourceControlError("unavailable");
    }
  } finally {
    await info.close();
  }
}

async function readPointer(directory: PinnedDirectory, name: string): Promise<string> {
  const file = await directory.readFile(name, POINTER_BYTES, { singleLink: true });
  const text = file.toString("utf8").replace(/\r?\n$/, "");
  if (!text || /[\0\r\n]/.test(text)) throw new SourceControlError("not_a_repository");
  return text;
}

async function resolveHead(gitDir: PinnedDirectory, common: PinnedDirectory): Promise<string | null> {
  const head = await readPointer(gitDir, "HEAD");
  if (OBJECT_ID.test(head)) return head;
  const ref = head.slice("ref: ".length);
  const segments = ref.split("/");
  if (!head.startsWith("ref: refs/heads/") || !segments.every(isSupportedGalleryComponent)) {
    throw new SourceControlError("unavailable");
  }
  const loose = await readPreviewFile(common, segments, POINTER_BYTES);
  const packed = loose === null ? await readPreviewFile(common, ["packed-refs"], PACKED_REFS_BYTES) : null;
  const id = loose?.toString("utf8").trim() ?? packed?.toString("utf8").split("\n")
    .find((line) => line.endsWith(` ${ref}`))?.split(" ", 1)[0];
  if (id === undefined) return null;
  if (!OBJECT_ID.test(id)) throw new SourceControlError("unavailable");
  return id;
}

function namesPath(pointer: string, from: string, absolute: string): boolean {
  return pointer === absolute || pointer === relative(from, absolute);
}

type PreviewRepository = {
  checkout: PinnedDirectory;
  objects: PinnedDirectory;
  head: string | null;
  identities: ReadonlyArray<{ dev: number; ino: number }>;
  close: () => Promise<void>;
};

async function openRepository(checkoutPath: string, repositoryRoot: string): Promise<PreviewRepository> {
  const directories: PinnedDirectory[] = [];
  function retain(directory: PinnedDirectory): PinnedDirectory {
    directories.push(directory);
    return directory;
  }
  const close = async () => { await Promise.all(directories.map((directory) => directory.close())); };
  try {
    const checkout = retain(await pinDirectory(checkoutPath));
    const project = checkoutPath === repositoryRoot ? checkout : retain(await pinDirectory(repositoryRoot));
    const common = retain(await project.child(".git"));
    if (await exists(common, "commondir")) throw new SourceControlError("not_a_repository");

    let gitDir = common;
    if (checkoutPath !== repositoryRoot) {
      const pointer = await readPointer(checkout, ".git");
      const linkedRoot = resolve(repositoryRoot, ".git", "worktrees");
      const location = pointer.slice("gitdir: ".length);
      const target = resolve(checkoutPath, location);
      const name = relative(linkedRoot, target);
      if (!pointer.startsWith("gitdir: ") || !isSupportedGalleryComponent(name) || !namesPath(location, checkoutPath, target)) {
        throw new SourceControlError("not_a_repository");
      }
      const linked = retain(await common.child("worktrees"));
      gitDir = retain(await linked.child(name));
      const reverse = await readPointer(gitDir, "gitdir");
      const commonPointer = await readPointer(gitDir, "commondir");
      if (!namesPath(reverse, target, resolve(checkoutPath, ".git"))
        || !namesPath(commonPointer, target, resolve(repositoryRoot, ".git"))) {
        throw new SourceControlError("not_a_repository");
      }
    }

    const objects = retain(await common.child("objects"));
    await ensureLocalObjectStore(objects);
    const head = await resolveHead(gitDir, common);
    const identities = await Promise.all(directories.map((directory) => directory.identity()));
    return { checkout, objects, head, identities, close };
  } catch (error: unknown) {
    await close();
    if (error instanceof SourceControlError) throw error;
    if (["ENOENT", "ENOTDIR", "ELOOP"].some((code) => isFsError(error, code))) {
      throw new SourceControlError("not_a_repository");
    }
    throw error;
  }
}

export async function withPreviewRepository<T>(
  checkout: string,
  repositoryRoot: string,
  read: (repository: Pick<PreviewRepository, "checkout" | "objects" | "head">) => Promise<T>,
): Promise<T> {
  const first = await openRepository(checkout, repositoryRoot);
  try {
    const result = await read(first);
    const current = await openRepository(checkout, repositoryRoot);
    try {
      if (current.identities.length !== first.identities.length || current.identities.some(({ dev, ino }, index) => {
        const before = first.identities[index]!;
        return dev !== before.dev || ino !== before.ino;
      })) {
        throw new SourceControlError("not_a_repository");
      }
      if (current.head !== first.head) throw new SourceControlError("unavailable");
      return result;
    } finally {
      await current.close();
    }
  } finally {
    await first.close();
  }
}
