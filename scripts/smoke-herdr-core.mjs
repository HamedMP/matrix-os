#!/usr/bin/env node
// Host bundle smoke for the staged herdr-core (spec 2772 A1): start the staged
// binary as the unit does (`hc serve`), then run, read and kill a terminal in a
// scratch HOME. Exits non-zero on any failure. Never touches a real core: it
// uses its own HC_SESSION and XDG directories and cleans them up.
//
// usage: smoke-herdr-core.mjs <hc-binary> [expected-version]
import { execFile, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const STEP_TIMEOUT_MS = 10_000;
const TOTAL_TIMEOUT_MS = 45_000;
const SENTINEL = "matrix-herdr-smoke-ok";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(check, label) {
  const deadline = Date.now() + STEP_TIMEOUT_MS;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`smoke: ${label} timed out`);
    await sleep(100);
  }
}

function holderPidsUnder(dir) {
  const pids = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^[0-9]+$/.test(entry)) continue;
    try {
      const args = readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0");
      if (args.includes("hold") && args.some((arg) => arg.startsWith(dir))) pids.push(Number(entry));
    } catch (error) {
      if (!["ENOENT", "EACCES", "ESRCH", "EPERM"].includes(error?.code)) throw error;
    }
  }
  return pids;
}

export async function smokeHerdrCore(binary, expectedVersion) {
  const hc = resolve(binary);
  const { stdout: versionOut } = await run(hc, ["--version"], { timeout: STEP_TIMEOUT_MS });
  const version = versionOut.trim().replace(/^hc\s+/, "");
  if (expectedVersion && version !== expectedVersion) {
    throw new Error(`smoke: staged hc is ${version}, expected ${expectedVersion}`);
  }
  const root = await mkdtemp(join(tmpdir(), "mhs-"));
  const runtimeDir = join(root, "r");
  await mkdir(runtimeDir, { mode: 0o700 });
  await mkdir(join(root, "home"));
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: join(root, "home"), SHELL: "/bin/sh",
    TERM: "xterm-256color", LANG: "C.UTF-8", HC_SESSION: "smoke",
    XDG_RUNTIME_DIR: runtimeDir, XDG_STATE_HOME: join(root, "state"), XDG_CONFIG_HOME: join(root, "config"),
  };
  const hcJson = async (args) => JSON.parse((await run(hc, [...args, "--json"], { env, timeout: STEP_TIMEOUT_MS })).stdout);
  const core = spawn(hc, ["serve"], { env, stdio: "ignore" });
  try {
    await until(() => existsSync(join(runtimeDir, "herdr-core", "smoke.sock")) || core.exitCode !== null, "core start");
    if (core.exitCode !== null) throw new Error("smoke: core exited at start");
    const started = await hcJson(["run", "--bg", "--name", "smoke", "--label", "matrix.owner=matrix", "--",
      "sh", "-c", `printf '%s\\n' ${SENTINEL}; sleep 60`]);
    if (typeof started.address !== "string") throw new Error("smoke: run returned no address");
    await until(async () => {
      const { stdout } = await run(hc, ["read", started.address], { env, timeout: STEP_TIMEOUT_MS });
      return stdout.includes(SENTINEL);
    }, "read");
    await run(hc, ["kill", started.address], { env, timeout: STEP_TIMEOUT_MS });
    await until(async () => {
      const listed = await hcJson(["ls"]);
      return !listed.terminals.some((terminal) => terminal.address === started.address);
    }, "kill");
    return { version, address: started.address };
  } finally {
    await run(hc, ["server", "stop"], { env, timeout: STEP_TIMEOUT_MS }).catch((error) => {
      console.warn("smoke: core stop failed", error?.message ?? error);
    });
    if (core.exitCode === null) core.kill("SIGKILL");
    for (const pid of holderPidsUnder(runtimeDir)) {
      try { process.kill(pid, "SIGKILL"); } catch (error) { if (error?.code !== "ESRCH") throw error; }
    }
    await rm(root, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [binary, expectedVersion] = process.argv.slice(2);
  if (!binary) {
    console.error("usage: smoke-herdr-core.mjs <hc-binary> [expected-version]");
    process.exit(2);
  }
  const timer = setTimeout(() => { console.error("smoke: herdr-core smoke timed out"); process.exit(1); }, TOTAL_TIMEOUT_MS);
  timer.unref();
  try {
    const result = await smokeHerdrCore(binary, expectedVersion);
    console.log(`herdr-core ${result.version} smoke passed`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
