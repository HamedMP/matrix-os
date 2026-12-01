import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, open, readdir, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { TaskSessionRefSchema } from "@matrix-os/contracts/project-tasks";

/**
 * A project chat's current run token for `matrix tasks` (spec 2699 section 5). A retained
 * Claude process keeps its launch environment across turns, but every turn gets a new run
 * token and the previous one is revoked. The gateway therefore rewrites this owner-only
 * file at each turn start and removes it at turn end; the launch environment only names
 * the file. Tokens die with the gateway, so files left by a crash are swept at first use.
 */
export const CHAT_BOARD_TOKEN_RELATIVE_DIR = join(".cache", "matrix", "chat-board-tokens");

const TOKEN_FILE = /^chat_[A-Za-z0-9_-]{1,128}\.token$/;

export interface ChatBoardTokenFiles {
  /** The file for this chat, or null when the chat id cannot name one. */
  path(chatId: string): string | null;
  /** Replace the chat's current token. Resolves true once the file holds it; failures are logged, never thrown. */
  write(chatId: string, token: string): Promise<boolean>;
  /** Remove the chat's file only while it still holds this token, so a newer turn's token survives. */
  clear(chatId: string, token: string): Promise<boolean>;
}

function code(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}

async function privateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("chat board token directory is not a directory");
  if ((info.mode & 0o077) !== 0) await chmod(path, 0o700);
}

export function createChatBoardTokenFiles(options: { homePath: string }): ChatBoardTokenFiles {
  const dir = join(options.homePath, CHAT_BOARD_TOKEN_RELATIVE_DIR);
  // One queue for every chat keeps a turn's clear and the next turn's write in call order.
  let queue: Promise<void> = Promise.resolve();
  let prepared: Promise<void> | undefined;

  const prepare = () => prepared ??= (async () => {
    await privateDirectory(join(options.homePath, ".cache"));
    await privateDirectory(join(options.homePath, ".cache", "matrix"));
    await privateDirectory(dir);
    // Tokens from an earlier gateway process are no longer valid: remove their files.
    for (const name of await readdir(dir)) {
      const file = join(dir, name);
      const info = await lstat(file).catch((error: unknown) => { if (code(error) === "ENOENT") return null; throw error; });
      if (!info || !info.isFile()) continue; // Never follow or remove a planted symlink or directory.
      await unlink(file).catch((error: unknown) => { if (code(error) !== "ENOENT") throw error; });
    }
  })().catch((error: unknown) => { prepared = undefined; throw error; });

  const enqueue = (label: "write" | "clear", operation: () => Promise<void>): Promise<boolean> => {
    const next = queue.then(operation).then(() => true, (error: unknown) => {
      // Names only: errors here can carry home paths.
      console.warn(`[project-tasks] chat board token ${label} failed:`, error instanceof Error ? error.name : "UnknownError");
      return false;
    });
    queue = next.then(() => undefined);
    return next;
  };

  const path = (chatId: string): string | null => {
    const name = `${chatId}.token`;
    return TaskSessionRefSchema.safeParse(chatId).success && TOKEN_FILE.test(name) ? join(dir, name) : null;
  };

  return {
    path,
    write(chatId, token) {
      const file = path(chatId);
      if (!file || !/^[A-Za-z0-9_-]{1,4096}$/.test(token)) return Promise.resolve(false);
      return enqueue("write", async () => {
        await prepare();
        const temporary = `${file}.${randomBytes(8).toString("hex")}.tmp`;
        try {
          const handle = await open(temporary, "wx", 0o600);
          try { await handle.writeFile(`${token}\n`); }
          finally { await handle.close(); }
          await rename(temporary, file);
        } catch (error: unknown) {
          await unlink(temporary).catch((cleanup: unknown) => {
            if (code(cleanup) !== "ENOENT") console.warn("[project-tasks] chat board token temp cleanup failed");
          });
          throw error;
        }
      });
    },
    clear(chatId, token) {
      const file = path(chatId);
      if (!file) return Promise.resolve(true);
      return enqueue("clear", async () => {
        let current: string;
        try {
          const info = await lstat(file);
          if (!info.isFile()) return;
          current = (await readFile(file, "utf8")).trim();
        } catch (error: unknown) {
          if (code(error) === "ENOENT") return;
          throw error;
        }
        if (current !== token) return;
        await unlink(file).catch((error: unknown) => { if (code(error) !== "ENOENT") throw error; });
      });
    },
  };
}
