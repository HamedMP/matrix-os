import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * One rename inside a directory that never replaces: `renameat2(RENAME_NOREPLACE)`
 * on Linux, `renameatx_np(RENAME_EXCL)` on macOS, both relative to the open
 * directory. Node cannot set that flag, so (as Trash restore does) the host's
 * isolated Python stdlib calls libc. Files, symlinks and folders all move in a
 * single step: the name is taken only if nothing holds it, and nothing is
 * unlinked afterwards.
 *
 * With `expect`, the entry at `from` must still be that device and inode, read
 * through the same directory descriptor right before the rename. The check and
 * the rename are two system calls; callers hold the owner publish lock for
 * `from` so a cooperating writer cannot land between them.
 */
const RENAME_WITHOUT_REPLACING = String.raw`
import ctypes
import errno
import os
import sys

directory, source, target, expected = sys.argv[1:]
if any(name in ("", ".", "..") or "/" in name for name in (source, target)):
    sys.exit(1)

libc = ctypes.CDLL(None, use_errno=True)
if sys.platform.startswith("linux"):
    rename = libc.renameat2
    flag = 1  # RENAME_NOREPLACE
elif sys.platform == "darwin":
    rename = libc.renameatx_np
    flag = 4  # RENAME_EXCL
else:
    sys.exit(20)
rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
rename.restype = ctypes.c_int

held = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
if expected:
    try:
        info = os.stat(source, dir_fd=held, follow_symlinks=False)
    except FileNotFoundError:
        sys.exit(19)
    if "%d:%d" % (info.st_dev, info.st_ino) != expected:
        sys.exit(18)
if rename(held, os.fsencode(source), held, os.fsencode(target), flag) != 0:
    code = ctypes.get_errno()
    if code in (errno.EEXIST, errno.ENOTEMPTY):
        sys.exit(17)
    if code == errno.ENOENT:
        sys.exit(19)
    if code in (errno.EINVAL, errno.ENOSYS, errno.ENOTSUP):
        sys.exit(20)
    sys.exit(1)
`;

/** `renamed`, or why not: the target name is `occupied`, the source is `changed` or `missing`, or the filesystem has no such rename (`unsupported`). */
export type RenameOutcome = "renamed" | "occupied" | "changed" | "missing" | "unsupported";

const OUTCOMES: Readonly<Record<number, RenameOutcome>> = { 17: "occupied", 18: "changed", 19: "missing", 20: "unsupported" };

export async function renameWithoutReplacing(
  directory: string,
  from: string,
  to: string,
  expect?: { dev: bigint | number; ino: bigint | number },
): Promise<RenameOutcome> {
  try {
    await run("/usr/bin/python3", ["-I", "-c", RENAME_WITHOUT_REPLACING, directory, from, to, expect ? `${expect.dev}:${expect.ino}` : ""], {
      env: {}, timeout: 5_000, killSignal: "SIGKILL", maxBuffer: 1024,
    });
    return "renamed";
  } catch (error: unknown) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    const outcome = typeof code === "number" ? OUTCOMES[code] : undefined;
    if (outcome) return outcome;
    throw error;
  }
}
