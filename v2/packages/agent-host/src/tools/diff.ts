import { open } from "node:fs/promises";
import { join } from "node:path";
import type { DiffFile, DiffResult } from "../chat.ts";
import { git } from "./exec.ts";

const maxPatch = 1_048_576;
const maxFiles = 500;
const maxUntrackedBytes = 64 * 1024;
const emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const statuses: Record<string, DiffFile["status"]> = { A: "added", M: "modified", D: "deleted", T: "modified" };

async function readSmallText(path: string) {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    if (size > maxUntrackedBytes) return null;
    const buffer = Buffer.alloc(size);
    await handle.read(buffer, 0, size, 0);
    return buffer.includes(0) ? null : buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}

async function untrackedText(path: string) {
  try {
    return await readSmallText(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && ["ENOENT", "EISDIR", "EACCES"].includes(String(error.code)))
      return null;
    throw error;
  }
}

function newFilePatch(path: string, text: string) {
  const rows = text.length === 0 ? [] : text.replace(/\n$/, "").split("\n");
  const header = `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n`;
  if (rows.length === 0) return { patch: header, additions: 0 };
  return {
    patch: `${header}@@ -0,0 +1,${rows.length} @@\n${rows.map((row) => `+${row}`).join("\n")}\n`,
    additions: rows.length,
  };
}

function lines(output: string) {
  return output.split("\n").filter(Boolean);
}

export async function readDiff(cwd: string): Promise<DiffResult> {
  const top = await git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return { kind: "not-repo" };
  const root = top.stdout.trim();
  const head = await git(root, ["rev-parse", "--verify", "-q", "HEAD"]);
  const base = head.ok ? "HEAD" : emptyTree;
  const [branch, numstat, names, untracked, patch] = await Promise.all([
    git(root, ["symbolic-ref", "--short", "-q", "HEAD"]),
    git(root, ["diff", base, "--numstat", "--no-renames"]),
    git(root, ["diff", base, "--name-status", "--no-renames"]),
    git(root, ["ls-files", "--others", "--exclude-standard"]),
    git(root, ["diff", base, "--no-color", "--no-ext-diff", "--no-renames"], 4 * maxPatch),
  ]);
  const kinds = new Map(
    lines(names.stdout).map((line) => {
      const [status = "M", ...path] = line.split("\t");
      return [path.join("\t"), statuses[status[0] ?? "M"] ?? "modified"];
    }),
  );
  const files: DiffFile[] = lines(numstat.stdout).map((line) => {
    const [added = "0", deleted = "0", ...path] = line.split("\t");
    const name = path.join("\t");
    return {
      path: name,
      status: kinds.get(name) ?? "modified",
      additions: Number.parseInt(added, 10) || 0,
      deletions: Number.parseInt(deleted, 10) || 0,
    };
  });
  let text = patch.stdout;
  const fresh = lines(untracked.stdout);
  const room = Math.max(0, maxFiles - files.length);
  let truncated = patch.overflow || files.length > maxFiles || fresh.length > room;
  const contents = await Promise.all(fresh.slice(0, room).map((path) => untrackedText(join(root, path))));
  for (const [index, path] of fresh.slice(0, room).entries()) {
    const content = contents[index] ?? null;
    const created = content === null ? null : newFilePatch(path, content);
    files.push({ path, status: "untracked", additions: created?.additions ?? 0, deletions: 0 });
    if (created) text += created.patch;
  }
  if (text.length > maxPatch) {
    text = text.slice(0, text.lastIndexOf("\n", maxPatch) + 1);
    truncated = true;
  }
  const name = branch.ok ? branch.stdout.trim().slice(0, 255) : "";
  return { kind: "repo", branch: name || null, files: files.slice(0, maxFiles), patch: text, truncated };
}
