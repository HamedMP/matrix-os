import { execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseEnv, promisify } from "node:util";
import { FREE_UPGRADE_DATA_LIMIT } from "@matrix-os/contracts/free-upgrade-transfer";
import { type BlobRef, type UpgradeBlobStore, digest } from "./blob-store.js";
import { inOwnerDirectory, replaceOwnerFile } from "./home.js";

const execute = promisify(execFile);
const TOOLS = "/opt/matrix/bin";

async function postgresEnv(): Promise<NodeJS.ProcessEnv> {
  if (!process.env.DATABASE_URL) {
    const config = parseEnv(await readFile("/opt/matrix/env/postgres.env", "utf8"));
    if (!config.POSTGRES_USER || !config.POSTGRES_PASSWORD || !config.POSTGRES_DB) throw new Error("upgrade_database_unavailable");
    return { PATH: "/usr/bin:/bin", LC_ALL: "C", PGHOST: "127.0.0.1", PGPORT: "5432",
      PGUSER: config.POSTGRES_USER, PGPASSWORD: config.POSTGRES_PASSWORD, PGDATABASE: config.POSTGRES_DB, PGCONNECT_TIMEOUT: "5" };
  }
  const url = new URL(process.env.DATABASE_URL);
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") throw new Error("upgrade_database_unavailable");
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") throw new Error("upgrade_database_not_local");
  return { PATH: "/usr/bin:/bin", LC_ALL: "C", PGHOST: url.hostname, PGPORT: url.port || "5432",
    PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)), PGCONNECT_TIMEOUT: "5" };
}

export async function pgInventory(signal: AbortSignal): Promise<string> {
  const query = [
    "SELECT format('SELECT json_build_array(%L,%L,count(*)) FROM %I.%I', schemaname,tablename,schemaname,tablename)",
    "FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')",
    "ORDER BY schemaname COLLATE \"C\",tablename COLLATE \"C\"",
    "\\gexec",
  ].join("\n");
  const child = spawn("/usr/bin/psql", ["-XqAt", "-v", "ON_ERROR_STOP=1"], {
    env: await postgresEnv(), stdio: ["pipe", "pipe", "ignore"], signal,
  });
  const result = commandResult(child);
  child.stdin.on("error", (error: unknown) => child.kill(error instanceof Error ? "SIGTERM" : "SIGKILL"));
  child.stdin.end(query);
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
      bytes += chunk.length;
      if (bytes > 1_048_576) throw new Error("upgrade_pg_inventory_limit");
      chunks.push(chunk);
    }
    await result;
    return digest(Buffer.concat(chunks));
  } finally {
    child.kill();
    await result.catch((error: unknown) => console.warn("[free-upgrade] pg inventory stopped", error instanceof Error ? error.name : typeof error));
  }
}

function commandResult(child: ReturnType<typeof spawn>): Promise<void> {
  // Register immediately, including when a stream consumer is still running.
  const result = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error("upgrade_command_failed")));
  });
  void result.catch((error: unknown) => console.warn("[free-upgrade] guest command failed", error instanceof Error ? error.name : typeof error));
  return result;
}

export async function capturePostgres(store: UpgradeBlobStore, signal: AbortSignal) {
  const child = spawn("/usr/bin/pg_dump", ["--format=custom", "--no-owner", "--no-acl"], {
    env: await postgresEnv(), stdio: ["ignore", "pipe", "ignore"], signal,
  });
  const closed = commandResult(child);
  try {
    const parts = await store.capture(child.stdout, FREE_UPGRADE_DATA_LIMIT);
    await closed;
    if (parts.length === 0) throw new Error("upgrade_postgres_dump_empty");
    return parts;
  } finally {
    child.kill();
    await Promise.allSettled([closed]);
  }
}

export async function restorePostgres(parts: BlobRef, store: UpgradeBlobStore, signal: AbortSignal) {
  if (parts.length === 0) throw new Error("upgrade_postgres_dump_empty");
  const env = await postgresEnv();
  const child = spawn("/usr/bin/pg_restore", [
    "--dbname", env.PGDATABASE!, "--clean", "--if-exists", "--single-transaction", "--exit-on-error", "--no-owner", "--no-acl",
  ], { env, stdio: ["pipe", "ignore", "ignore"], signal });
  const closed = commandResult(child);
  try {
    await pipeline(Readable.from(store.read(parts, FREE_UPGRADE_DATA_LIMIT)), child.stdin, { signal });
    await closed;
  } finally {
    child.kill();
    await Promise.allSettled([closed]);
  }
}

export async function captureKernel(root: string, tmp: string, store: UpgradeBlobStore, signal: AbortSignal) {
  try {
    return await inOwnerDirectory(root, "system/matrix.db", false, async (fd, name) => {
      const input = `/proc/${process.pid}/fd/${fd.fd}/${name}`;
      if (!(await lstat(input)).isFile()) throw new Error("upgrade_kernel_invalid");
      const output = join(tmp, "kernel.db");
      // Repeat the no-follow open in the subprocess before SQLite opens the snapshot source.
      const command = 'const fs=require("node:fs"),c=fs.constants;const fd=fs.openSync(process.argv[1],c.O_RDONLY|c.O_NOFOLLOW|c.O_NONBLOCK);if(!fs.fstatSync(fd).isFile())process.exit(2);const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(process.argv[1],{readOnly:true});db.prepare("VACUUM INTO ?").run(process.argv[2]);db.close();fs.closeSync(fd);';
      await execute(process.execPath, ["-e", command, input, output], { signal, timeout: 120_000, maxBuffer: 4096 });
      return captureSnapshotFile(output, store, signal, FREE_UPGRADE_DATA_LIMIT);
    });
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function restoreKernel(root: string, parts: BlobRef | null, store: UpgradeBlobStore, signal: AbortSignal) {
  if (parts) await inOwnerDirectory(root, "system/matrix.db", true, (fd, name) =>
    replaceOwnerFile(fd, name, store.read(parts, FREE_UPGRADE_DATA_LIMIT), 0o600, signal),
  );
}

export async function runHostControl(operation: string, id: string, signal: AbortSignal, directory?: string) {
  await execute("/usr/bin/sudo", ["-n", `${TOOLS}/matrix-free-upgrade-host`, operation, id, ...(directory ? [directory] : [])], {
    signal, timeout: 120_000, maxBuffer: 4096,
  });
}

export async function captureSnapshotFile(path: string, store: UpgradeBlobStore, signal: AbortSignal, limit: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error("upgrade_snapshot_file_invalid");
    return await store.capture(file.createReadStream({ autoClose: false, signal }), stat.size);
  } finally {
    await file.close();
  }
}
