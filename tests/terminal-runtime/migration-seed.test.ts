import { execFile } from "node:child_process";
import { lstat, lutimes, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { buildMigrationSeed, sweepMigrationSnapshots } from "../../packages/terminal-runtime/src/migration-seed.js";

const run = promisify(execFile);
const helper = resolve("distro/customer-vps/host-bin/matrix-terminal-seed");

test("seed strips every escape sequence (OSC 52, OSC 0, OSC 7501) and prints the marker", async () => {
  const root = await mkdtemp(join(tmpdir(), "mxseed-"));
  try {
    const file = join(root, "seed");
    const text = "\x1b[31mhello\x1b[0m\x1b]52;c;secret\x07\x1b]0;title\x1b\\\x9d7501;working\x9c\x1bPqimage\x1b\\\x1b(B\r\b\n\tworld";
    await writeFile(file, buildMigrationSeed(text, new Date("2026-01-02T14:02:00Z"), ["Was running · watch"]));
    const { stdout } = await run(helper, [file, "/bin/pwd"], { cwd: root, timeout: 2_000 });
    expect(stdout).toBe(`hello\n\tworld\nMoved to the new terminal engine · 14:02 · 2 lines kept above\nWas running · watch\n${root}\n`);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("sweeps snapshots after 7 days and skips symlinks", async () => {
  const root = await mkdtemp(join(tmpdir(), "mxseed-"));
  try {
    const snapshot = join(root, "seed-aaaa");
    const retiredPrompt = join(root, "seed-aaaa.prompt.4294967295");
    const link = join(root, "seed-bbbb");
    const directory = join(root, "seed-cccc");
    await writeFile(snapshot, "old");
    await writeFile(retiredPrompt, "");
    await utimes(retiredPrompt, 1, 1);
    await mkdir(directory);
    await symlink(directory, link);
    await utimes(snapshot, 1, 1);
    await lutimes(link, 1, 1);
    expect(await sweepMigrationSnapshots(root, 8 * 86_400_000)).toBe(2);
    expect(await sweepMigrationSnapshots(root, 8 * 86_400_000)).toBe(0);
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
});
