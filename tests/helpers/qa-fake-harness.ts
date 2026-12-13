import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** The QA-only fake harnesses (scripts/qa/fake-harness), installed the way qa-env installs them. */
export const FAKE_HARNESS_SOURCE = resolve(__dirname, "../../scripts/qa/fake-harness");
export const FAKE_HARNESS_INSTALLER = join(FAKE_HARNESS_SOURCE, "install.mjs");

export async function writeQaHandle(home: string, handle = "studio-qa"): Promise<void> {
  await mkdir(join(home, "system"), { recursive: true });
  await writeFile(join(home, "system", "handle.json"), JSON.stringify({ handle, displayName: "Studio v2 QA" }));
}

export function runInstaller(args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [FAKE_HARNESS_INSTALLER, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { status: 0, stdout, stderr: "" };
  } catch (error: unknown) {
    const failed = error as { status?: number; stdout?: string; stderr?: string };
    if (typeof failed.status !== "number") throw error;
    return { status: failed.status, stdout: failed.stdout ?? "", stderr: failed.stderr ?? "" };
  }
}

/**
 * A disposable QA-shaped runtime: an agent prefix (devnode-qa), a QA home (devhome-qa) whose
 * system/handle.json names studio-qa, a project directory, and both fakes installed into the prefix.
 */
export type FakeHarness = "claude" | "codex" | "pi";

export async function installQaFakeHarness(harnesses: readonly FakeHarness[] = ["claude", "codex", "pi"]) {
  // Short paths: the Codex runner's control socket, <home>/system/coding-agents/provider-events/
  // sess_<uuid>.sock, must fit the 108-byte Unix socket path limit.
  const root = realpathSync(await mkdtemp(join(tmpdir(), "qf-")));
  const prefix = join(root, "n");
  const home = join(root, "h");
  const project = join(root, "p");
  await mkdir(prefix, { recursive: true });
  await mkdir(project, { recursive: true });
  await writeQaHandle(home);
  const installed = runInstaller(["install", "--prefix", prefix, "--home", `${home}=primary`, "--harness", harnesses.join(",")]);
  if (installed.status !== 0) throw new Error(`QA fake install failed: ${installed.stderr}`);
  const env = { HOME: home, MATRIX_NODE_PREFIX: prefix, PATH: `${join(prefix, "bin")}:${process.env.PATH ?? ""}` };
  return {
    root, prefix, home, project, env,
    bin: (harness: FakeHarness) => join(prefix, "bin", harness),
    async receipts(harness: FakeHarness): Promise<Array<Record<string, any>>> {
      const directory = join(home, ".matrix-qa-fake-harness", "receipts");
      const names = (await readdir(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [] as string[];
        throw error;
      })).filter((name) => name.startsWith(`${harness}-`)).sort();
      return Promise.all(names.map(async (name) => JSON.parse(await readFile(join(directory, name), "utf8"))));
    },
    async close() { await rm(root, { recursive: true, force: true }); },
  };
}
