import { randomUUID } from "node:crypto";
import { lstat, mkdir, opendir, readlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const MIGRATION_RETENTION_MS = 7 * 24 * 60 * 60_000;
const SNAPSHOT_NAME = /^seed-[a-f0-9-]+$/;
const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;

// ECMA-48 strings, CSI, and other ESC sequences, including their 8-bit forms.
// An unterminated control string consumes the rest of the capture.
const CONTROL_SEQUENCES = /(?:\x1b\]|\x9d)[\s\S]*?(?:\x07|\x1b\\|\x9c|$)|(?:\x1b[P^_X]|[\x90\x98\x9e\x9f])[\s\S]*?(?:\x1b\\|\x9c|$)|(?:\x1b\[|\x9b)[0-?]*[ -/]*(?:[@-~]|$)|\x1b[ -/]*[0-~]|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

function plain(text: string): string {
  return text.replace(CONTROL_SEQUENCES, "");
}

export function buildMigrationSeed(capture: string, now: Date, notices: string[], rollback = false): string {
  const clean = plain(capture).replace(/\n$/, "");
  const rows = clean ? clean.split("\n").slice(-10_000) : [];
  const time = now.toISOString().slice(11, 16);
  const title = rollback ? "Moved back to Zellij" : "Moved to the new terminal engine";
  return [...rows, `${title} · ${time} · ${rows.length.toLocaleString("en-US")} lines kept above`, ...notices.map(plain), ""].join("\n");
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

export async function sweepMigrationSnapshots(directory: string, now: number): Promise<number> {
  const info = await lstat(directory).catch((error: unknown) => {
    if (missing(error)) return undefined;
    throw error;
  });
  if (!info?.isDirectory()) return 0;
  let removed = 0;
  for await (const entry of await opendir(directory)) {
    if (!entry.isFile() || !SNAPSHOT_NAME.test(entry.name.replace(/\.(?:go|prompt\.\d+)$/, ""))) continue;
    const path = join(directory, entry.name);
    try {
      const file = await lstat(path);
      if (!file.isFile() || now - file.mtimeMs < MIGRATION_RETENTION_MS) continue;
      const owner = /\.prompt\.(\d+)$/.exec(entry.name);
      if (owner) {
        const held = await readlink(`/proc/${owner[1]}/fd/9`).then((descriptor) => descriptor === path, (error: unknown) => {
          if (missing(error)) return false;
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "EACCES" || code === "EPERM") return true;
          throw error;
        });
        if (held) continue;
      }
      await unlink(path);
      removed++;
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }
  return removed;
}

export async function stageMigrationSeed(directory: string, text: string): Promise<string> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw new Error("Invalid migration directory");
  const path = join(directory, `seed-${randomUUID()}`);
  const bytes = Buffer.from(text);
  if (bytes.length > MAX_CAPTURE_BYTES) throw new Error("Migration seed too large");
  await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
  return path;
}

export async function releaseMigrationSeed(directory: string, name: string): Promise<void> {
  if (!SNAPSHOT_NAME.test(name)) throw new Error("Invalid migration seed name");
  try { await writeFile(join(directory, `${name}.go`), "", { flag: "wx", mode: 0o600 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

export async function waitForMigrationSeed(path: string, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    try { await lstat(path); }
    catch (error) {
      if (missing(error)) return;
      throw error;
    }
    await delay(50, undefined, { signal });
  }
  signal.throwIfAborted();
}
