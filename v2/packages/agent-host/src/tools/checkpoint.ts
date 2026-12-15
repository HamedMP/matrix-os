import { createHash } from "node:crypto";
import { mkdtemp, rm, copyFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { Checkpoint } from "../chat.ts";
import { HostError } from "./errors.ts";
import { exec, git } from "./exec.ts";

export async function repoRoot(cwd: string) {
  const top = await git(cwd, ["rev-parse", "--show-toplevel"]);
  return top.ok ? realpath(top.stdout.trimEnd()) : null;
}

export class Checkouts {
  private writes = new Set<string>();
  private active = new Map<string, Set<{ overlap: boolean }>>();
  async exclusive<T>(root: string, run: () => Promise<T>) {
    if (this.writes.has(root) || this.active.has(root))
      throw new HostError("Wait for the other work in this checkout to finish.");
    this.writes.add(root);
    try {
      return await run();
    } finally {
      this.writes.delete(root);
    }
  }
  get busy() {
    return this.writes.size > 0;
  }
  async enter(cwd: string) {
    if (cwd === homedir()) return null;
    const root = await repoRoot(cwd);
    if (!root || root === homedir()) return null;
    if (this.writes.has(root)) throw new HostError("Checkout in use.");
    const group = this.active.get(root) ?? new Set<{ overlap: boolean }>();
    const lease = { overlap: group.size > 0 };
    for (const other of group) other.overlap = true;
    group.add(lease);
    this.active.set(root, group);
    return {
      lease,
      root,
      release: () => {
        group.delete(lease);
        if (!group.size) this.active.delete(root);
      },
    };
  }
}

export async function snapshot(cwd: string, root: string) {
  const temp = await mkdtemp(join(tmpdir(), "matrix-index-"));
  try {
    const index = join(temp, "index");
    const location = await git(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
    if (!location.ok) return null;
    await copyFile(location.stdout.trimEnd(), index);
    const run = (args: string[]) => exec("git", args, { cwd, index, timeoutMs: 12000 });
    const [head, branch, staged] = await Promise.all([
      run(["rev-parse", "--verify", "HEAD"]),
      run(["rev-parse", "--abbrev-ref", "HEAD"]),
      run(["write-tree"]),
    ]);
    if (!head.ok || !branch.ok || !staged.ok) return null;
    const guard = createHash("sha256")
      .update(JSON.stringify([root, cwd, head.stdout, branch.stdout, staged.stdout]))
      .digest("hex");
    if (!(await run(["add", "-A", "--", "."])).ok) return null;
    const tree = await run(["write-tree"]);
    return tree.ok ? { tree: tree.stdout.trim(), guard } : null;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return null;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

type Snapshot = Awaited<ReturnType<typeof snapshot>>;
export async function checkpoint(cwd: string, root: string, first: Snapshot) {
  if (!first) return;
  const last = await snapshot(cwd, root);
  if (!last || last.guard !== first.guard || last.tree === first.tree) return;
  const names = await git(root, ["diff", "--name-only", "--no-renames", "-z", first.tree, last.tree]);
  if (!names.ok) return;
  return Checkpoint.safeParse({
    before: first.tree,
    after: last.tree,
    guard: last.guard,
    paths: names.stdout.split("\0").filter(Boolean),
    restored: false,
  }).data;
}

export async function restore(cwd: string, root: string, point: Checkpoint) {
  const conflict = new HostError(
    "The branch, staged files or working tree changed. Review the diff before continuing.",
  );
  if (point.restored) throw conflict;
  const patch = await git(root, [
    "diff",
    "--binary",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    point.after,
    point.before,
  ]);
  if (!patch.ok || !patch.stdout || patch.stdout.includes("\uFFFD"))
    throw new HostError("This checkpoint is unavailable or too large.");
  const apply = (check: boolean) =>
    exec("git", ["apply", "--whitespace=nowarn", ...(check ? ["--check"] : []), "-"], {
      cwd: root,
      input: patch.stdout,
    });
  if (!(await apply(true)).ok) throw conflict;
  const current = await snapshot(cwd, root);
  if (current?.tree !== point.after || current.guard !== point.guard) throw conflict;
  if (!(await apply(false)).ok) throw new HostError("Restore failed. Inspect the working tree.");
  const result = await snapshot(cwd, root);
  if (result?.tree !== point.before || result.guard !== point.guard)
    throw new HostError("Could not verify the restore. Inspect the working tree.");
}
