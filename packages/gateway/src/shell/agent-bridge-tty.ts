import { constants } from "node:fs";
import { open, readFile, readlink, stat, type FileHandle } from "node:fs/promises";

const MAX_ANCESTORS = 16;
const OWN_PTY = /^\/dev\/pts\/[0-9]+$/;
const OPEN_TTY = constants.O_WRONLY | constants.O_NOCTTY | constants.O_NONBLOCK | constants.O_NOFOLLOW;

function disappeared(error: unknown): boolean {
  return error instanceof Error && "code" in error && ["ENOENT", "ESRCH", "ENXIO", "EACCES", "EPERM", "ELOOP"].includes(String(error.code));
}

async function openAncestorDescriptor(fd: string, device: bigint): Promise<FileHandle | undefined> {
  const path = await readlink(fd).catch((error: unknown) => {
    if (disappeared(error)) return undefined;
    throw error;
  });
  if (!path || !OWN_PTY.test(path)) return;
  const expected = await stat(fd, { bigint: true });
  if (!expected.isCharacterDevice() || expected.rdev !== device) return;

  const handle = await open(path, OPEN_TTY);
  let matches = false;
  try {
    const actual = await handle.stat({ bigint: true });
    matches = actual.isCharacterDevice() && actual.rdev === device && actual.dev === expected.dev && actual.ino === expected.ino;
    if (matches) return handle;
  } finally {
    if (!matches) await handle.close();
  }
}

/** Codex creates a new session for command hooks. Recover only the nearest same-UID controlling PTY. */
async function openCodexAncestorTty(): Promise<FileHandle | undefined> {
  if (process.platform !== "linux" || !process.getuid) return;
  const uid = process.getuid();
  let pid = process.ppid;
  let device: bigint | undefined;
  for (let depth = 0; depth < MAX_ANCESTORS && pid > 1; depth += 1) {
    const proc = `/proc/${pid}`;
    try {
      if ((await stat(proc)).uid !== uid) return;
      const info = await readFile(`${proc}/stat`, "utf8");
      const end = info.lastIndexOf(") ");
      if (end < 0) return;
      const [, parent, , , tty] = info.slice(end + 2).split(" ");
      const number = Number(tty);
      if (!Number.isInteger(number)) return;
      if (number !== 0) {
        const ancestorDevice = BigInt(number >>> 0);
        if (device !== undefined && device !== ancestorDevice) return;
        device = ancestorDevice;
        for (const index of [2, 0, 1]) {
          const handle = await openAncestorDescriptor(`${proc}/fd/${index}`, device).catch((error: unknown) => {
            if (disappeared(error)) return undefined;
            throw error;
          });
          if (handle) return handle;
        }
      }
      pid = Number(parent);
    } catch (error: unknown) {
      if (disappeared(error)) return;
      throw error;
    }
  }
}

export async function withAgentBridgeTty(detachedCodex: boolean, write: (tty: FileHandle) => Promise<void>): Promise<void> {
  const tty = await open("/dev/tty", OPEN_TTY).catch((error: unknown) => {
    if (detachedCodex && disappeared(error)) return openCodexAncestorTty();
    throw error;
  });
  if (!tty) return;
  try {
    await write(tty);
  } finally {
    await tty.close();
  }
}
