import { constants } from "node:fs";
import { link, mkdir, open, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { AgentsError } from "../errors.js";

const directory = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const hasCode = (error: unknown, code: string) => error instanceof Error && "code" in error && error.code === code;

/** Resolve each component from its open parent, including the final exclusive link. */
export async function publishResultFile(home: string, goal: string, filename: string, text: string) {
  const handles: FileHandle[] = [];
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(goal) || !/^[a-z0-9_-]+-[0-9]+\.md$/.test(filename)) throw new AgentsError("invalid_request");
  const pinned = (handle: FileHandle) => join(process.platform === "linux" ? "/proc/self/fd" : "/dev/fd", String(handle.fd));
  try {
    handles.push(await open(home, directory));
    for (const component of ["agents", "results", goal]) {
      const path = join(pinned(handles.at(-1)!), component);
      try { await mkdir(path, { mode: 0o700 }); }
      catch (error: unknown) { if (!hasCode(error, "EEXIST")) throw error; }
      handles.push(await open(path, directory));
    }
    const base = pinned(handles.at(-1)!);
    const target = join(base, filename);
    const tmp = join(base, ".result-" + randomUUID());
    const staged = await open(tmp, "wx", 0o600);
    try {
      try { await staged.writeFile(text); } finally { await staged.close(); }
      try { await link(tmp, target); }
      catch (error: unknown) {
        if (!hasCode(error, "EEXIST")) throw error;
        const existing = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const stat = await existing.stat();
          if (!stat.isFile() || stat.size !== Buffer.byteLength(text) || await existing.readFile("utf8") !== text) throw new AgentsError("conflict");
        } finally { await existing.close(); }
      }
    } finally { await unlink(tmp); }
  } finally { await Promise.all(handles.map(handle => handle.close())); }
}
