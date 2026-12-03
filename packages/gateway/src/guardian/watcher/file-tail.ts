import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { MAX_LINE_BYTES, createLineSplitter, type LineSplitter, type WatcherLine } from "./journal.js";

/**
 * Read-only tail of `$MATRIX_HOME/system/logs/*.jsonl`. Files present at the
 * first poll are read from their end; files that appear later are read from
 * the start. A changed inode or a shrunk file restarts at offset 0.
 */

/** The kernel and gateway write these logs, so their lines belong to the gateway service. */
const LOG_UNIT = "matrix-gateway";
const MAX_TRACKED_FILES = 64;
/** Bytes read per file per poll, so a burst cannot balloon memory. */
const MAX_READ_BYTES = 256 * 1024;
/** A larger unread backlog is skipped: catching up would cost more than the stale lines are worth. */
const MAX_BACKLOG_BYTES = 1024 * 1024;
const FILE_NAME = /^[A-Za-z0-9._-]{1,128}\.jsonl$/;

interface Tracked {
  ino: number;
  offset: number;
  splitter: LineSplitter;
  seen: boolean;
}

export interface JsonlTailerOptions {
  dir: string;
  onLine: (line: WatcherLine) => void;
  now: () => number;
  log: (message: string) => void;
}

export function createJsonlTailer(options: JsonlTailerOptions): { poll(): Promise<void> } {
  /** Capped at MAX_TRACKED_FILES; entries for vanished files are removed each poll. */
  const files = new Map<string, Tracked>();
  let first = true;
  let warnedBacklog = false;

  const emit = (message: string) => options.onLine({ unit: LOG_UNIT, message, at: options.now() });

  async function readFrom(path: string, tracked: Tracked, size: number): Promise<void> {
    if (size - tracked.offset > MAX_BACKLOG_BYTES) {
      tracked.offset = size;
      tracked.splitter = createLineSplitter(emit, MAX_LINE_BYTES);
      if (!warnedBacklog) {
        warnedBacklog = true;
        options.log("WARNING: log backlog over 1 MiB skipped");
      }
      return;
    }
    const length = Math.min(size - tracked.offset, MAX_READ_BYTES);
    if (length <= 0) return;
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, tracked.offset);
      tracked.offset += bytesRead;
      tracked.splitter.push(buffer.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
  }

  async function pollFile(name: string, startAtEnd: boolean): Promise<void> {
    const path = join(options.dir, name);
    const info = await stat(path);
    if (!info.isFile()) return;
    let tracked = files.get(name);
    if (tracked && (tracked.ino !== info.ino || info.size < tracked.offset)) {
      files.delete(name);
      tracked = undefined;
      startAtEnd = false;
    }
    if (!tracked) {
      if (files.size >= MAX_TRACKED_FILES) return;
      tracked = { ino: info.ino, offset: startAtEnd ? info.size : 0, splitter: createLineSplitter(emit, MAX_LINE_BYTES), seen: true };
      files.set(name, tracked);
    }
    tracked.seen = true;
    await readFrom(path, tracked, info.size);
  }

  return {
    async poll() {
      let names: string[];
      try {
        names = await readdir(options.dir);
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") options.log(`log directory unreadable: ${code ?? "unknown"}`);
        return;
      }
      for (const tracked of files.values()) tracked.seen = false;
      // Newest names sort last (dated files), so the cap keeps reading current logs first.
      const matching = names.filter((name) => FILE_NAME.test(name)).sort().reverse();
      for (const name of matching) {
        try {
          await pollFile(name, first);
        } catch (err: unknown) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code !== "ENOENT") options.log(`log file unreadable: ${code ?? "unknown"}`);
          files.delete(name);
        }
      }
      for (const [name, tracked] of files) if (!tracked.seen) files.delete(name);
      first = false;
    },
  };
}
