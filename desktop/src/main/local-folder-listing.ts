import { createHmac, randomBytes } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { defaultFilesExclusions } from "@matrix-os/contracts";
import {
  isHomeRelativeFolderPath, parseStudioListFoldersResult, STUDIO_FOLDER_LIST_MAX_ENTRIES, STUDIO_LOCAL_COMPUTER_ID, StudioFolderEntryNameSchema,
  type StudioFolderBrowserErrorCode, type StudioFolderEntry, type StudioListFoldersRequest, type StudioListFoldersResult,
} from "@matrix-os/contracts/studio";
import {
  LOCAL_FOLDER_LISTING_INVOKE, NATIVE_FOLDER_LISTING_CHANNEL, SSH_FOLDER_INVENTORY_CHANNEL, type SavedSshFolderBinding,
} from "../shared/local-folder-listing-ipc";
import { SavedSshReadError } from "./local-terminals/saved-ssh-read";

const MAX_ACTIVE_LISTS = 4;
const MAX_SCANNED_ENTRIES = 10_000;
const MAX_GIT_METADATA = 2048;
const LIST_TIMEOUT_MS = 5000;
const channel = NATIVE_FOLDER_LISTING_CHANNEL;
const contract = LOCAL_FOLDER_LISTING_INVOKE[channel];

class ListingError extends Error {
  constructor(readonly code: StudioFolderBrowserErrorCode) { super(code); }
}

function filesystemError(error: unknown): StudioFolderBrowserErrorCode {
  if (error instanceof ListingError || error instanceof SavedSshReadError) return error.code;
  switch ((error as NodeJS.ErrnoException | undefined)?.code) {
    case "ENOENT": return "not_found";
    case "ENOTDIR": return "not_directory";
    case "EACCES":
    case "EPERM": return "permission_denied";
    case "ELOOP": return "invalid_path";
    default: return "unavailable";
  }
}

function homeRelative(home: string, directory: string): string | null {
  const nativePath = relative(home, directory);
  if (isAbsolute(nativePath)) return null;
  const path = nativePath.split(sep).join("/");
  return isHomeRelativeFolderPath(path) ? path : null;
}

function matchesExclusion(path: string, exclusions: readonly string[]): boolean {
  const lower = path.toLowerCase();
  return exclusions.some((entry) => lower === entry || lower.startsWith(`${entry}/`));
}

function pathExcluded(path: string, exclusions: readonly string[]): boolean {
  return path.toLowerCase().split("/").includes(".git") || matchesExclusion(path, exclusions);
}

function fileIdentity(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.birthtimeNs}:${info.ctimeNs}:${info.mtimeNs}`;
}

/** Use kernel file identities to retire reads and cursors after replacement or changes to the listing. */
async function observeDirectory(root: string, path: string, signal: AbortSignal) {
  let directory = root;
  const identity: string[] = [];
  for (const segment of ["", ...(path ? path.split("/") : [])]) {
    signal.throwIfAborted();
    directory = join(directory, segment);
    const info = await lstat(directory, { bigint: true });
    if (info.isSymbolicLink()) throw new ListingError("invalid_path");
    if (!info.isDirectory()) throw new ListingError("not_directory");
    identity.push(fileIdentity(info));
  }
  if (await realpath(directory) !== directory) throw new ListingError("invalid_path");
  return { directory, path, identity: identity.join("/") };
}

async function readGitMetadata(root: string, parent: Awaited<ReturnType<typeof observeDirectory>>, name: string, signal: AbortSignal): Promise<string | null> {
  const path = join(parent.directory, name);
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.size === 0n || before.size > BigInt(MAX_GIT_METADATA)) return null;
  const identity = fileIdentity(before);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat({ bigint: true });
    // O_NOFOLLOW checks only HEAD itself. Bind the open handle to the file and to the verified parent chain before reading.
    const currentParent = await observeDirectory(root, parent.path, signal);
    if (!info.isFile() || fileIdentity(info) !== identity || currentParent.identity !== parent.identity) return null;
    const buffer = Buffer.alloc(Number(info.size) + 1);
    const { bytesRead } = await file.read(buffer);
    const finalParent = await observeDirectory(root, parent.path, signal);
    const finalFile = await lstat(path, { bigint: true });
    return bytesRead === Number(info.size) && finalParent.identity === parent.identity && fileIdentity(finalFile) === identity
      ? buffer.toString("utf8", 0, bytesRead).trimEnd() : null;
  } finally { await file.close(); }
}

/** Read the checkout's HEAD only. A gitfile may name a worktree Git directory inside the same home. */
async function repositoryMarker(root: string, path: string, exclusions: readonly string[], signal: AbortSignal): Promise<Pick<StudioFolderEntry, "isGitRepo" | "branch">> {
  try {
    const checkout = await observeDirectory(root, path, signal);
    const marker = join(checkout.directory, ".git");
    const info = await lstat(marker);
    if (info.isSymbolicLink()) return { isGitRepo: false };
    let gitDirectory = marker;
    if (info.isFile()) {
      const contents = await readGitMetadata(root, checkout, ".git", signal);
      const match = contents && /^gitdir: (.+)$/.exec(contents);
      if (!match) return { isGitRepo: false };
      gitDirectory = resolve(checkout.directory, match[1]!);
    } else if (!info.isDirectory()) return { isGitRepo: false };
    const withinHome = homeRelative(root, gitDirectory);
    // `.git` is reserved for browsing. For this read, only the bounded HEAD is used.
    if (!withinHome || matchesExclusion(withinHome, exclusions)) return { isGitRepo: false };
    const git = await observeDirectory(root, withinHome, signal);
    const head = await readGitMetadata(root, git, "HEAD", signal);
    if ((await observeDirectory(root, path, signal)).identity !== checkout.identity) return { isGitRepo: false };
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

async function scanDirectory(directory: string, path: string, includeHidden: boolean, exclusions: readonly string[], signal: AbortSignal) {
  const entries: { name: string; isDir: boolean }[] = [];
  let scanned = 0;
  for await (const entry of await opendir(directory)) {
    signal.throwIfAborted();
    if (++scanned > MAX_SCANNED_ENTRIES) break;
    const name = entry.name;
    if ((!includeHidden && name.startsWith(".")) || (!entry.isDirectory() && !entry.isFile())
      || !StudioFolderEntryNameSchema.safeParse(name).success || pathExcluded(path ? `${path}/${name}` : name, exclusions)) continue;
    entries.push({ name, isDir: entry.isDirectory() });
  }
  entries.sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1);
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
  ssh?: {
    inventory(): Promise<readonly SavedSshFolderBinding[]>;
    listFolders(request: StudioListFoldersRequest, signal: AbortSignal, bindingId: string): Promise<StudioListFoldersResult>;
  };
}) {
  const secret = randomBytes(32);
  let active = 0;
  const { ssh } = options;

  ipc.handle(SSH_FOLDER_INVENTORY_CHANNEL, async (event, payload) => {
    if (!options.isMainWindowSender(event)) throw new Error("invalid request");
    const inventory = LOCAL_FOLDER_LISTING_INVOKE[SSH_FOLDER_INVENTORY_CHANNEL];
    if (!inventory.request.safeParse(payload).success) return { status: "error", code: "invalid_request" };
    if (!ssh || active >= MAX_ACTIVE_LISTS) return { status: "error", code: "unavailable" };
    const signal = AbortSignal.timeout(LIST_TIMEOUT_MS);
    active += 1;
    const work = (async () => {
      const profile = await options.profileId();
      signal.throwIfAborted();
      if (!options.isMainWindowSender(event)) throw new ListingError("target_changed");
      const bindings = await ssh.inventory();
      if (await options.profileId() !== profile || !options.isMainWindowSender(event)) throw new ListingError("target_changed");
      signal.throwIfAborted();
      return inventory.response.parse({ status: "ok", bindings });
    })().catch((error: unknown) => ({ status: "error" as const, code: signal.aborted ? "timeout" as const : filesystemError(error) }))
      .finally(() => { active -= 1; });
    return beforeDeadline(signal, work);
  });

  ipc.handle(channel, async (event, payload): Promise<StudioListFoldersResult> => {
    if (!options.isMainWindowSender(event)) throw new Error("invalid request");
    const parsed = contract.request.safeParse(payload);
    if (!parsed.success) {
      const pathOnly = parsed.error.issues.every((issue) => issue.path[0] === "path");
      return { status: "error", code: pathOnly ? "invalid_path" : "invalid_request" };
    }
    const { computerId, path, includeHidden = false, cursor, bindingId } = parsed.data;
    const local = computerId === STUDIO_LOCAL_COMPUTER_ID;
    if (local && bindingId) return { status: "error", code: "invalid_request" };
    if (!local && !bindingId) return { status: "error", code: "target_changed" };
    if (active >= MAX_ACTIVE_LISTS || (local && (process.platform === "win32" || !isAbsolute(options.home)))) return { status: "error", code: "unavailable" };
    const signal = AbortSignal.timeout(local ? LIST_TIMEOUT_MS : 10_000);
    const assertSender = () => {
      signal.throwIfAborted();
      if (!options.isMainWindowSender(event)) throw new ListingError("target_changed");
    };

    async function read(): Promise<StudioListFoldersResult> {
      const profile = await options.profileId();
      assertSender();
      if (!local) {
        if (!ssh || !bindingId) return { status: "error", code: "unavailable" };
        const reply = await ssh.listFolders({ computerId, path, includeHidden, ...(cursor ? { cursor } : {}) }, signal, bindingId);
        assertSender();
        if (await options.profileId() !== profile) return { status: "error", code: "target_changed" };
        assertSender();
        return parseStudioListFoldersResult({ computerId, path }, reply) ?? { status: "error", code: "target_changed" };
      }
      const root = await realpath(options.home);
      const protectedPaths = await Promise.all((options.protectedPaths ?? []).map(async (directory) => {
        try { return await realpath(directory); }
        catch (error: unknown) {
          if (filesystemError(error) !== "not_found") throw error;
          return resolve(directory);
        }
      }));
      const exclusions = [...defaultFilesExclusions(process.platform), ...protectedPaths.flatMap((directory) => {
        const path = homeRelative(root, directory);
        return path ? [path] : [];
      })].map((path) => path.toLowerCase());
      if (pathExcluded(path, exclusions)) throw new ListingError("forbidden");
      const original = await observeDirectory(root, path, signal);
      const cursorFor = (offset: number) => {
        const tag = createHmac("sha256", secret).update(JSON.stringify([profile, root, computerId, path, includeHidden, original.identity, offset])).digest("base64url");
        return `${offset}.${tag}`;
      };
      const offset = cursor ? Number(cursor.split(".", 1)[0]) : 0;
      if (cursor && (!Number.isSafeInteger(offset) || offset < 1 || offset > MAX_SCANNED_ENTRIES || cursor !== cursorFor(offset))) {
        throw new ListingError("invalid_cursor");
      }
      const { entries, capped } = await scanDirectory(original.directory, path, includeHidden, exclusions, signal);
      const end = offset + STUDIO_FOLDER_LIST_MAX_ENTRIES;
      const page: StudioFolderEntry[] = [];
      for (const entry of entries.slice(offset, end)) {
        assertSender();
        const marker = entry.isDir ? await repositoryMarker(root, path ? `${path}/${entry.name}` : entry.name, exclusions, signal) : { isGitRepo: false };
        page.push({ ...entry, ...marker });
      }
      const current = await observeDirectory(root, path, signal);
      if (current.identity !== original.identity || await realpath(options.home) !== root || await options.profileId() !== profile) {
        throw new ListingError("target_changed");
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
