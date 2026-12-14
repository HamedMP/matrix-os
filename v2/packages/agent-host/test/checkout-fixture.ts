import { mkdtemp, writeFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { git } from "../src/tools/exec.ts";

export async function checkout() {
  const dir = await mkdtemp(join(import.meta.dirname, ".checkout-"));
  const cwd = join(dir, "repo");
  await mkdir(cwd);
  const run = async (...args: string[]) => {
    const result = await git(cwd, args);
    if (!result.ok) throw new Error(args.join(" "));
    return result.stdout.trim();
  };
  const write = (path: string, body: string) => writeFile(join(cwd, path), body);
  await run("init", "-b", "main");
  await run("config", "user.name", "Test");
  await run("config", "user.email", "test@example.invalid");
  await run("config", "commit.gpgsign", "false");
  await write("tracked", "base\n");
  await run("add", "tracked");
  await run("commit", "-m", "base");
  return { dir, cwd, run, write, cleanup: () => rm(dir, { recursive: true, force: true }) };
}
