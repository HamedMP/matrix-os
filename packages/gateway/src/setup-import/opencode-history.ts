import { lstat } from "node:fs/promises";
import { relative, sep } from "node:path";
import { Worker } from "node:worker_threads";
import { resolveWithinHome } from "../path-security.js";

const HISTORY_PATH = ".local/share/opencode/opencode.db";
const MAX_DATABASE_BYTES = 1024 * 1024 * 1024;
const READ_TIMEOUT_MS = 10_000;
const MAX_ACTIVE_READERS = 4;
let activeReaders = 0;

async function historyDatabase(home: string): Promise<string | null> {
  const path = resolveWithinHome(home, HISTORY_PATH);
  if (!path) return null;
  const segments = relative(home, path).split(sep);
  try {
    for (let depth = 1; depth < segments.length; depth += 1) {
      const directory = resolveWithinHome(home, segments.slice(0, depth).join(sep));
      if (!directory || !(await lstat(directory)).isDirectory()) return null;
    }
    const database = await lstat(path);
    if (!database.isFile() || database.size > MAX_DATABASE_BYTES) return null;
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      const sidecar = await lstat(`${path}${suffix}`).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      });
      if (sidecar && (!sidecar.isFile() || sidecar.size > MAX_DATABASE_BYTES)) return null;
    }
    return path;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function openOpenCodeHistory(home: string) {
  const path = await historyDatabase(home);
  if (!path) return null;
  if (activeReaders >= MAX_ACTIVE_READERS) throw new Error("OpenCode history reader busy");
  const filename = import.meta.url.endsWith(".ts") ? "./opencode-history-worker.ts" : "./opencode-history-worker.js";
  const worker = new Worker(new URL(filename, import.meta.url), {
    workerData: path, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 320 },
  });
  activeReaders += 1;
  let failed = false;
  worker.on("error", () => { failed = true; });
  worker.on("exit", () => { failed = true; });

  function request(input: string | null, timeoutMs = READ_TIMEOUT_MS): Promise<unknown> {
    if (failed) return Promise.reject(new Error("OpenCode history reader unavailable"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        failed = true;
        worker.off("message", onMessage);
        worker.off("exit", onExit);
        reject(new Error("OpenCode history read timed out"));
      }, timeoutMs);
      const onMessage = (reply: unknown) => {
        clearTimeout(timer);
        worker.off("exit", onExit);
        resolve(reply);
      };
      const onExit = () => {
        clearTimeout(timer);
        worker.off("message", onMessage);
        reject(new Error("OpenCode history reader stopped"));
      };
      worker.once("message", onMessage);
      worker.once("exit", onExit);
      worker.postMessage(input);
    });
  }

  return {
    async list(timeoutMs?: number): Promise<string[]> {
      const reply = await request(null, timeoutMs);
      if (!Array.isArray(reply) || !reply.every((id): id is string => typeof id === "string")) throw new Error("Invalid OpenCode session list");
      return reply;
    },
    async read(id: string): Promise<Buffer | null> {
      const reply = await request(id);
      return typeof reply === "string" ? Buffer.from(reply) : null;
    },
    async close(): Promise<void> {
      try {
        await worker.terminate();
      } finally {
        activeReaders -= 1;
      }
    },
  };
}

export async function listOpenCodeHistory(home: string, deadline: number): Promise<string[]> {
  if (deadline <= Date.now()) return [];
  const history = await openOpenCodeHistory(home);
  if (!history) return [];
  try {
    return await history.list(Math.max(1, deadline - Date.now()));
  } catch (error: unknown) {
    console.warn("[setup-import] OpenCode history unavailable:", error instanceof Error ? error.name : "unknown");
    return [];
  } finally {
    await history.close();
  }
}
