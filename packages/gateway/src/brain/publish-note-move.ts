import { execFile } from "node:child_process";
import type { BigIntStats } from "node:fs";
import { promisify } from "node:util";
import { BrainError } from "./errors.js";

const run = promisify(execFile);

// Node's rename replaces an occupied destination. Pin both parent directories and ask the
// kernel to rename exclusively. The caller holds both publication locks and the source inode.
const MOVE_NOTE = String.raw`
import ctypes, errno, os, stat, sys
home, source, target, dev, ino, mtime, size = sys.argv[1:]
dirs = os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW
root = os.open(home, dirs)

def parent(path):
    parts = path.split("/")
    if parts[0] != "brain" or any(p in ("", ".", "..") for p in parts):
        sys.exit(1)
    fd = os.dup(root)
    for part in parts[:-1]:
        child = os.open(part, dirs, dir_fd=fd)
        os.close(fd)
        fd = child
    return fd, os.fsencode(parts[-1])

libc = ctypes.CDLL(None, use_errno=True)
if sys.platform.startswith("linux"):
    move, flag = libc.renameat2, 1
elif sys.platform == "darwin":
    move, flag = libc.renameatx_np, 4
else:
    sys.exit(1)
move.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
src, old = parent(source)
dst, new = parent(target)
try:
    entry = os.stat(old, dir_fd=src, follow_symlinks=False)
except FileNotFoundError:
    sys.exit(17)
expected = tuple(map(int, (dev, ino, mtime, size)))
def matches(entry):
    return stat.S_ISREG(entry.st_mode) and (entry.st_dev, entry.st_ino, entry.st_mtime_ns, entry.st_size) == expected

if not matches(entry):
    sys.exit(17)
if move(src, old, dst, new, flag) != 0:
    sys.exit(17 if ctypes.get_errno() in (errno.ENOENT, errno.EEXIST, errno.ENOTEMPTY) else 1)
try:
    if not matches(os.stat(new, dir_fd=dst, follow_symlinks=False)):
        sys.exit(17)
except FileNotFoundError:
    sys.exit(17)
`;

export async function publishNoteMove(home: string, from: string, to: string, original: BigIntStats): Promise<void> {
  try {
    await run("/usr/bin/python3", ["-I", "-c", MOVE_NOTE, home, from, to,
      String(original.dev), String(original.ino), String(original.mtimeNs), String(original.size)],
    { env: {}, timeout: 5_000, killSignal: "SIGKILL", maxBuffer: 1024 });
  } catch (error: unknown) {
    if (error instanceof Error && "code" in error && error.code === 17) throw new BrainError("conflict");
    throw new BrainError("unavailable");
  }
}
