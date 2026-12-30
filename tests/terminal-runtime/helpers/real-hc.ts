// A real, pinned herdr-core (`hc`) for terminal-runtime tests (spec 2772:
// behavior is asserted against a real core in a temporary HOME). Each core
// runs under its own HC_SESSION and XDG directories, so it never touches the
// developer's own core.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const PINNED_HC_VERSION = (JSON.parse(
  readFileSync(join(process.cwd(), "desktop/herdr-core.json"), "utf8"),
) as { version: string }).version;

function findOnPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (dir && existsSync(join(dir, name))) return join(dir, name);
  }
  return null;
}

/** The hc binary under test, or null when this machine has none. */
export function resolveRealHc(): string | null {
  const explicit = process.env.MATRIX_TEST_HC_PATH?.trim();
  if (explicit) return explicit;
  const bundled = join(process.cwd(), "desktop/build/herdr/hc");
  if (existsSync(bundled)) return bundled;
  return findOnPath("hc");
}

/**
 * Lanes that set MATRIX_REQUIRE_REAL_HC=1 (the Terminal Perf job) fail when the
 * binary is missing instead of skipping, so a required lane cannot pass empty.
 */
export function realHcOrSkip(): { hc: string | null; skip: boolean } {
  const hc = resolveRealHc();
  if (!hc && process.env.MATRIX_REQUIRE_REAL_HC === "1") {
    throw new Error("MATRIX_REQUIRE_REAL_HC=1 but no hc binary was found");
  }
  return { hc, skip: hc === null };
}

export interface ScratchCore {
  hc: string;
  root: string;
  env: Record<string, string>;
  socketPath: string;
  /** Starts `hc serve` in the foreground, as the systemd unit does. */
  start(): Promise<ChildProcess>;
  hcJson(args: string[]): Promise<unknown>;
  dispose(): Promise<void>;
}

export async function createScratchCore(hc: string, session = "mxtest"): Promise<ScratchCore> {
  const root = await mkdtemp(join(tmpdir(), "hc-"));
  const runtimeDir = join(root, "r");
  await mkdir(runtimeDir, { mode: 0o700 });
  await mkdir(join(root, "home"));
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: join(root, "home"),
    SHELL: "/bin/sh",
    TERM: "xterm-256color",
    LANG: "C.UTF-8",
    HC_SESSION: session,
    XDG_RUNTIME_DIR: runtimeDir,
    XDG_STATE_HOME: join(root, "state"),
    XDG_CONFIG_HOME: join(root, "config"),
  };
  const children: ChildProcess[] = [];
  const socketPath = join(runtimeDir, "herdr-core", `${session}.sock`);
  return {
    hc,
    root,
    env,
    socketPath,
    async start() {
      const child = spawn(hc, ["serve"], { env, stdio: "ignore" });
      children.push(child);
      const deadline = Date.now() + 10_000;
      // A killed core leaves its socket file behind, so wait for an answer, not the file.
      for (;;) {
        if (Date.now() > deadline) throw new Error("scratch core did not answer");
        if (child.exitCode !== null) throw new Error("scratch core exited");
        if (existsSync(socketPath)) {
          const answered = await run(hc, ["server", "status", "--json"], { env, timeout: 2_000 }).then(
            ({ stdout }) => (JSON.parse(stdout) as { pid?: number }).pid === child.pid,
            () => false,
          );
          if (answered) return child;
        }
        await new Promise((done) => setTimeout(done, 50));
      }
    },
    async hcJson(args) {
      const { stdout } = await run(hc, [...args, "--json"], { env, timeout: 10_000 });
      return JSON.parse(stdout);
    },
    async dispose() {
      await run(hc, ["server", "stop"], { env, timeout: 10_000 }).catch((error: unknown) => {
        console.warn("[real-hc] scratch core stop failed", error instanceof Error ? error.message : error);
      });
      for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
      // Holders outlive the core by design; end the ones bound to this scratch root.
      for (const pid of holdersUnder(runtimeDir)) {
        try { process.kill(pid, "SIGKILL"); }
        catch (error: unknown) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
      }
      await rm(root, { recursive: true, force: true });
    },
  };
}

function holdersUnder(runtimeDir: string): number[] {
  const pids: number[] = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^[0-9]+$/.test(entry)) continue;
    try {
      const cmdline = readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0");
      if (cmdline.includes("hold") && cmdline.some((arg) => arg.startsWith(runtimeDir))) pids.push(Number(entry));
      else if (readlinkSync(`/proc/${entry}/cwd`).startsWith(runtimeDir)) pids.push(Number(entry));
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "EACCES" && code !== "ESRCH" && code !== "EPERM") throw error;
    }
  }
  return pids;
}
