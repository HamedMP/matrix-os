import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  MAX_WHITEBOARD_DRAFT_BYTES, MAX_WHITEBOARD_DRAFTS,
  WhiteboardDraftHeaderSchema, type WhiteboardDraftHeader, type WhiteboardDraftRequest,
} from "@matrix-os/contracts/whiteboard-drafts";

const SCOPE = /^[a-f0-9]{64}$/;
const RECORD_FILE = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.draft$/i;
const TEMP_FILE = /^staging-[a-f0-9-]{36}$/i;
const HEADER_BYTES = 4096;
const STAGING_TTL_MS = 60 * 60 * 1000;
const MAX_PENDING = 16;

function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function read(path: string, headerOnly: boolean) {
  try {
    const noFollow = process.platform === "win32" ? 0 : constants.O_NOFOLLOW;
    const file = await open(path, constants.O_RDONLY | noFollow);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > MAX_WHITEBOARD_DRAFT_BYTES + HEADER_BYTES) return null;
      const bytes = Buffer.alloc(Math.min(stat.size, HEADER_BYTES));
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
      const headerLength = bytes.subarray(0, bytesRead).indexOf(10);
      if (headerLength < 0) return null;
      const parsed = WhiteboardDraftHeaderSchema.safeParse(JSON.parse(bytes.toString("utf8", 0, headerLength)));
      if (!parsed.success) return null;
      if (headerOnly) return { header: parsed.data };
      // A positional read does not move the descriptor offset.
      const payload = (await file.readFile()).subarray(headerLength + 1).toString("utf8");
      if (!payload || Buffer.byteLength(payload) > MAX_WHITEBOARD_DRAFT_BYTES) return null;
      return { header: parsed.data, payload };
    } finally {
      await file.close();
    }
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}

async function list(directory: string): Promise<WhiteboardDraftHeader[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile() && RECORD_FILE.test(entry.name)).slice(0, MAX_WHITEBOARD_DRAFTS);
  const drafts = await Promise.all(files.map(async ({ name }) => (await read(join(directory, name), true))?.header));
  return drafts.filter((draft): draft is WhiteboardDraftHeader => Boolean(draft)).sort((a, b) => b.updatedAt - a.updatedAt);
}

async function sweepStaging(directory: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries.filter((item) => item.isFile() && TEMP_FILE.test(item.name)).slice(0, MAX_PENDING)) {
    const path = join(directory, entry.name);
    try {
      const stat = await lstat(path);
      if (stat.isFile() && Date.now() - stat.mtimeMs > STAGING_TTL_MS) await rm(path, { force: true });
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }
}

export function createNativeWhiteboardDraftStore(userData: string) {
  let pending = 0;
  let tail = Promise.resolve();

  return async (scope: string, request: WhiteboardDraftRequest): Promise<unknown> => {
    if (!SCOPE.test(scope) || pending >= MAX_PENDING) throw new Error("Draft storage unavailable");
    const before = tail;
    let complete!: () => void;
    tail = new Promise<void>((resolve) => { complete = resolve; });
    pending++;
    try {
      await before;
      const directory = join(userData, "whiteboard-drafts", scope);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      if (request.action === "list") {
        await sweepStaging(directory);
        return { drafts: await list(directory) };
      }
      const id = request.action === "put" ? request.draft.draftId : request.draftId;
      const path = join(directory, `${id}.draft`);
      if (request.action === "read") {
        const result = await read(path, false);
        return { draft: result?.payload === undefined ? null : { ...result.header, payload: result.payload } };
      }
      const current = await read(path, true);
      if (request.action === "remove") {
        if (current?.header.revision !== request.revision) return { ok: false };
        await rm(path, { force: true });
        return { ok: true };
      }
      if (!current && (await list(directory)).length >= MAX_WHITEBOARD_DRAFTS) return { ok: false };
      const { payload, ...header } = request.draft;
      if (Buffer.byteLength(payload) > MAX_WHITEBOARD_DRAFT_BYTES) throw new Error("Draft is too large");
      const staging = join(directory, `staging-${randomUUID()}`);
      try {
        await writeFile(staging, `${JSON.stringify({ ...header, updatedAt: Date.now() })}\n${payload}`, { flag: "wx", mode: 0o600 });
        await rename(staging, path);
        return { ok: true };
      } finally {
        await rm(staging, { force: true });
      }
    } finally {
      pending--;
      complete();
    }
  };
}
