import { randomUUID } from "node:crypto";
import { z } from "zod/v4";
import {
  STUDIO_FOLDER_LIST_MAX_ENTRIES, StudioFolderEntrySchema, StudioFolderPathSchema, StudioListFoldersRequestSchema,
  type StudioListFoldersRequest, type StudioListFoldersResult,
} from "@matrix-os/contracts/studio";
import { SAVED_SSH_FOLDER_COMMAND } from "./saved-ssh-folder-command";

const MAX_REPLY_BYTES = 256 * 1024;
const MAX_ENTRIES = STUDIO_FOLDER_LIST_MAX_ENTRIES;
const MAX_CURSORS = 256;
const CURSOR_TTL_MS = 60_000;
const READ_TIMEOUT_MS = 8_000;
const MAX_ACTIVE_READS = 8;
const ExecReply = z.object({
  code: z.number().int().nullable(),
  stdout: z.string().max(Math.ceil(MAX_REPLY_BYTES / 3) * 4).regex(/^[A-Za-z0-9+/]*={0,2}$/),
  timed_out: z.boolean(),
  truncated: z.boolean(),
});
const BindingError = z.object({ code: z.enum(["invalid_request", "offline", "ssh_auth_required", "target_changed", "timeout", "unavailable"]) });
type ListingError = Extract<StudioListFoldersResult, { status: "error" }>["code"];
type Entry = Extract<StudioListFoldersResult, { status: "ok" }>["entries"][number];
const EXIT_ERRORS = new Map<number, ListingError>([
  [10, "invalid_path"], [11, "not_found"], [12, "not_directory"], [13, "permission_denied"],
  [14, "invalid_cursor"], [15, "unavailable"], [16, "forbidden"], [17, "target_changed"],
]);

export type WithSavedSshRead = <T>(computerId: string, read: (binding: {
  bindingId: string;
  run(argv: readonly string[], input?: string): Promise<unknown>;
}) => Promise<T>, signal?: AbortSignal) => Promise<T>;

type Page = { bindingId: string; computerId: string; path: string; hidden: boolean; after: string; identity: string; expiresAt: number };
type CommandRead = { status: "error"; code: ListingError } | { status: "ok"; page: NonNullable<ReturnType<typeof parsePage>>; bindingId: string };

function parsePage(encoded: string) {
  const buffer = Buffer.from(encoded, "base64");
  if (buffer.length > MAX_REPLY_BYTES) return null;
  const fields = new TextDecoder("utf-8", { fatal: true }).decode(buffer).split("\0");
  if (fields.shift() !== "mx-folders-v1" || fields.pop() !== "") return null;
  const identity = fields.shift();
  if (!identity || !/^\d{1,20}:\d{1,20}:-?\d{1,20}:-?\d{1,20}:[0-9a-f]{64}$/.test(identity)) return null;
  const done = fields.pop();
  if ((done !== "complete" && done !== "more" && done !== "scan-limit") || fields.pop() !== "" || fields.length % 3 !== 0
    || fields.length > MAX_ENTRIES * 3 || (done === "more" && fields.length !== MAX_ENTRIES * 3)) return null;
  const entries: Entry[] = [];
  const names = new Set<string>();
  for (let i = 0; i < fields.length; i += 3) {
    const [name, git, branch] = fields.slice(i, i + 3);
    if (git !== "0" && git !== "1") return null;
    const entry = StudioFolderEntrySchema.safeParse({ name, isDir: true, isGitRepo: git === "1", ...(branch ? { branch } : {}) });
    if (!entry.success || names.has(entry.data.name)) return null;
    names.add(entry.data.name);
    entries.push(entry.data);
  }
  return { entries, identity, after: done === "more" ? entries.at(-1)?.name : undefined, truncated: done !== "complete" };
}

const fail = (code: ListingError): StudioListFoldersResult => ({ status: "error", code });

export function createSavedSshFolderLister(withSavedSshRead: WithSavedSshRead) {
  const cursors = new Map<string, Page>();
  let activeReads = 0;
  return async (request: StudioListFoldersRequest, callerSignal?: AbortSignal, expectedBindingId?: string): Promise<StudioListFoldersResult> => {
    const parsed = StudioListFoldersRequestSchema.safeParse(request);
    if (!parsed.success) return fail(StudioFolderPathSchema.safeParse(request?.path).success ? "invalid_request" : "invalid_path");
    const { computerId, path, includeHidden, cursor } = parsed.data;
    if (!computerId.startsWith("ssh:")) return fail("invalid_request");
    const hidden = includeHidden === true;
    const prior = cursor === undefined ? undefined : cursors.get(cursor);
    if (cursor !== undefined && (!prior || prior.expiresAt <= Date.now() || prior.computerId !== computerId || prior.path !== path || prior.hidden !== hidden)) {
      return fail("invalid_cursor");
    }
    if (activeReads >= MAX_ACTIVE_READS) return fail("unavailable");
    const deadline = AbortSignal.timeout(READ_TIMEOUT_MS);
    const signal = callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline;
    activeReads += 1;
    try {
      signal.throwIfAborted();
      const observed = await withSavedSshRead<CommandRead>(computerId, async ({ bindingId, run }) => {
        if ((expectedBindingId !== undefined && expectedBindingId !== bindingId) || (prior && prior.bindingId !== bindingId)) {
          return { status: "error", code: "target_changed" };
        }
        const reply = ExecReply.safeParse(await run([
          "/bin/bash", "--noprofile", "--norc", "-p", "-c", SAVED_SSH_FOLDER_COMMAND,
          "matrix-list-folders", path, hidden ? "1" : "0", prior?.after ?? "", prior?.identity ?? "",
        ]));
        if (!reply.success) return { status: "error", code: "unavailable" };
        if (reply.data.timed_out) return { status: "error", code: "timeout" };
        if (reply.data.code !== 0 || reply.data.truncated) return { status: "error", code: EXIT_ERRORS.get(reply.data.code ?? -1) ?? "unavailable" };
        const page = parsePage(reply.data.stdout);
        return page ? { status: "ok", page, bindingId } : { status: "error", code: "unavailable" };
      }, signal);
      signal.throwIfAborted();
      if (observed.status === "error") return observed;
      const { page, bindingId } = observed;
      const nextCursor = page.after ? randomUUID() : undefined;
      if (nextCursor && page.after) {
        if (cursors.size >= MAX_CURSORS) cursors.delete(cursors.keys().next().value!);
        cursors.set(nextCursor, {
          bindingId, computerId, path, hidden, after: page.after, identity: page.identity, expiresAt: Date.now() + CURSOR_TTL_MS,
        });
      }
      const entries = page.entries.sort((a, b) => a.name.localeCompare(b.name));
      return { status: "ok", computerId, path, entries, truncated: page.truncated, ...(nextCursor ? { nextCursor } : {}) };
    } catch (error: unknown) {
      if (deadline.aborted) return fail("timeout");
      const failure = BindingError.safeParse(error);
      return fail(failure.success ? failure.data.code : "unavailable");
    } finally { activeReads -= 1; }
  };
}
