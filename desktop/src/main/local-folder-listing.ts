import { createHmac, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import {
  STUDIO_FOLDER_LIST_MAX_ENTRIES, StudioFolderEntryNameSchema,
  type StudioFolderBrowserErrorCode, type StudioFolderEntry, type StudioListFoldersResult,
} from "@matrix-os/contracts/studio";
import { LOCAL_FOLDER_LISTING_INVOKE, NATIVE_FOLDER_LISTING_CHANNEL } from "../shared/local-folder-listing-ipc";
import { scanDarwinLocalDirectory } from "./local-folder-darwin";
import { fileIdentity, LocalFolderReadError, observeLocalDirectory, readLocalGitMetadata } from "./local-folder-files";
import { captureLocalFolderRoot, localFolderExcluded, localFolderRelativePath, matchesLocalFolderExclusion } from "./local-folder-authority";

const MAX_ACTIVE_LISTS = 4;
const MAX_SCANNED_ENTRIES = 10_000;
const LIST_TIMEOUT_MS = 5000;
const channel = NATIVE_FOLDER_LISTING_CHANNEL;
const contract = LOCAL_FOLDER_LISTING_INVOKE[channel];

function filesystemError(error: unknown): StudioFolderBrowserErrorCode {
  if (error instanceof LocalFolderReadError) return error.code;
  switch ((error as NodeJS.ErrnoException | undefined)?.code) {
    case "ENOENT": return "not_found";
    case "ENOTDIR": return "not_directory";
    case "EACCES":
    case "EPERM": return "permission_denied";
    case "ELOOP": return "invalid_path";
    default: return "unavailable";
  }
}

/** Read the checkout's HEAD only. A gitfile may name a worktree Git directory inside the same home. */
async function repositoryMarker(root: string, path: string, exclusions: readonly string[], signal: AbortSignal): Promise<Pick<StudioFolderEntry, "isGitRepo" | "branch">> {
  try {
    const checkout = await observeLocalDirectory(root, path, signal);
    const marker = join(checkout.directory, ".git");
    const info = await lstat(marker);
    if (info.isSymbolicLink()) return { isGitRepo: false };
    let gitDirectory = marker;
    if (info.isFile()) {
      const contents = await readLocalGitMetadata(root, checkout, ".git", signal);
      const match = contents && /^gitdir: (.+)$/.exec(contents);
      if (!match) return { isGitRepo: false };
      gitDirectory = resolve(checkout.directory, match[1]!);
    } else if (!info.isDirectory()) return { isGitRepo: false };
    const withinHome = localFolderRelativePath(root, gitDirectory);
    // `.git` is reserved for browsing. For this read, only the bounded HEAD is used.
    if (!withinHome || matchesLocalFolderExclusion(withinHome, exclusions)) return { isGitRepo: false };
    const git = await observeLocalDirectory(root, withinHome, signal);
    const head = await readLocalGitMetadata(root, git, "HEAD", signal);
    if ((await observeLocalDirectory(root, path, signal)).identity !== checkout.identity) return { isGitRepo: false };
    const branch = head && /^ref: refs\/heads\/([^\p{Cc}]{1,255})$/u.exec(head)?.[1];
    if (branch) return { isGitRepo: true, branch };
    return { isGitRepo: Boolean(head && /^(?:[\da-f]{40}|[\da-f]{64})$/.test(head)) };
  } catch (error: unknown) {
    signal.throwIfAborted();
    const code = filesystemError(error);
    if (code === "unavailable" && (error as NodeJS.ErrnoException | undefined)?.code !== "EISDIR") {
      console.warn("[studio-folders] Git marker unavailable", error instanceof Error ? error.name : "UnknownError");
    }
    return { isGitRepo: false };
  }
}

async function scanDirectory(root: string, original: Awaited<ReturnType<typeof observeLocalDirectory>>, includeHidden: boolean,
  exclusions: readonly string[], signal: AbortSignal) {
  const directory = await open(original.directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const opened = await directory.stat({ bigint: true });
    const named = await observeLocalDirectory(root, original.path, signal);
    if (!opened.isDirectory() || fileIdentity(opened) !== original.file || named.identity !== original.identity) {
      throw new LocalFolderReadError("target_changed");
    }
    const { entries, capped } = process.platform === "darwin"
      ? await scanDarwinLocalDirectory(original.directory, opened, MAX_SCANNED_ENTRIES, signal)
      : await scanFdDirectory(directory.fd, signal);
    const visible = entries.filter(({ name }) => (includeHidden || !name.startsWith("."))
      && StudioFolderEntryNameSchema.safeParse(name).success
      && !localFolderExcluded(original.path ? `${original.path}/${name}` : name, exclusions));
    visible.sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1);
    return { entries: visible, capped };
  } finally { await directory.close(); }
}

async function scanFdDirectory(fd: number, signal: AbortSignal) {
  if (process.platform !== "linux") throw new LocalFolderReadError("unavailable");
  const entries: { name: string; isDir: boolean }[] = [];
  let scanned = 0;
  for await (const entry of await opendir(`/proc/self/fd/${fd}`)) {
    signal.throwIfAborted();
    if (++scanned > MAX_SCANNED_ENTRIES) break;
    if (entry.isDirectory() || entry.isFile()) entries.push({ name: entry.name, isDir: entry.isDirectory() });
  }
  return { entries, capped: scanned > MAX_SCANNED_ENTRIES };
}

async function beforeDeadline<T>(signal: AbortSignal, work: Promise<T>): Promise<T | { status: "error"; code: "timeout" }> {
  if (signal.aborted) return { status: "error", code: "timeout" };
  let onAbort: (() => void) | undefined;
  const deadline = new Promise<{ status: "error"; code: "timeout" }>((resolve) => {
    onAbort = () => resolve({ status: "error", code: "timeout" });
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try { return await Promise.race([work, deadline]); }
  finally { if (onAbort) signal.removeEventListener("abort", onAbort); }
}

export function registerLocalFolderListingIpc(ipc: {
  handle(channel: string, listener: (event: unknown, payload: unknown) => Promise<unknown>): void;
}, options: {
  home: string;
  profileId(): Promise<string>;
  isMainWindowSender(event: unknown): boolean;
  protectedPaths?: readonly string[];
}) {
  const secret = randomBytes(32);
  let active = 0;

  ipc.handle(channel, async (event, payload): Promise<StudioListFoldersResult> => {
    if (!options.isMainWindowSender(event)) throw new Error("invalid request");
    const parsed = contract.request.safeParse(payload);
    if (!parsed.success) {
      const pathOnly = parsed.error.issues.every((issue) => issue.path[0] === "path");
      return { status: "error", code: pathOnly ? "invalid_path" : "invalid_request" };
    }
    const { computerId, path, includeHidden = false, cursor } = parsed.data;
    if (active >= MAX_ACTIVE_LISTS || process.platform === "win32" || !isAbsolute(options.home)) return { status: "error", code: "unavailable" };
    const signal = AbortSignal.timeout(LIST_TIMEOUT_MS);
    const assertSender = () => {
      signal.throwIfAborted();
      if (!options.isMainWindowSender(event)) throw new LocalFolderReadError("target_changed");
    };

    async function read(): Promise<StudioListFoldersResult> {
      const profile = await options.profileId();
      assertSender();
      const { root, exclusions } = await captureLocalFolderRoot(options.home, options.protectedPaths ?? []);
      if (localFolderExcluded(path, exclusions)) throw new LocalFolderReadError("forbidden");
      const original = await observeLocalDirectory(root, path, signal);
      const cursorFor = (offset: number) => {
        const tag = createHmac("sha256", secret).update(JSON.stringify([profile, root, computerId, path, includeHidden, original.identity, offset])).digest("base64url");
        return `${offset}.${tag}`;
      };
      const offset = cursor ? Number(cursor.split(".", 1)[0]) : 0;
      if (cursor && (!Number.isSafeInteger(offset) || offset < 1 || offset > MAX_SCANNED_ENTRIES || cursor !== cursorFor(offset))) {
        throw new LocalFolderReadError("invalid_cursor");
      }
      const { entries, capped } = await scanDirectory(root, original, includeHidden, exclusions, signal);
      const end = offset + STUDIO_FOLDER_LIST_MAX_ENTRIES;
      const page: StudioFolderEntry[] = [];
      for (const entry of entries.slice(offset, end)) {
        assertSender();
        const marker = entry.isDir ? await repositoryMarker(root, path ? `${path}/${entry.name}` : entry.name, exclusions, signal) : { isGitRepo: false };
        page.push({ ...entry, ...marker });
      }
      const current = await observeLocalDirectory(root, path, signal);
      if (current.identity !== original.identity || await realpath(options.home) !== root || await options.profileId() !== profile) {
        throw new LocalFolderReadError("target_changed");
      }
      assertSender();
      return contract.response.parse({
        status: "ok", computerId, path, entries: page, truncated: capped || end < entries.length,
        ...(end < entries.length ? { nextCursor: cursorFor(end) } : {}),
      });
    }

    active += 1;
    const work = read().catch((error: unknown): StudioListFoldersResult => {
      const code = signal.aborted ? "timeout" : filesystemError(error);
      if (code === "unavailable") console.warn("[studio-folders] Directory listing unavailable", error instanceof Error ? error.name : "UnknownError");
      return { status: "error", code };
    }).finally(() => { active -= 1; });
    return beforeDeadline(signal, work);
  });
}
