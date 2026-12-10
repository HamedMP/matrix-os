import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { codexProviderControlPath, createCodexControlClient } from "../../packages/gateway/src/coding-agents/codex-control-client.js";
import {
  CODEX_CONTROL_SOCKET_MAX_BYTES,
  CodexControlPathUnavailable,
  assertCodexRunnerControlPath,
  sweepCodexControlSocketsForHome,
} from "../../packages/gateway/src/coding-agents/codex-control-path.mjs";
import { codexProviderEventPath } from "../../packages/gateway/src/coding-agents/codex-event-bridge.js";
import { deleteProjectSessionFiles } from "../../packages/gateway/src/project-session-deletion.js";
import type { WorkspaceSession } from "../../packages/gateway/src/agent-session-manager.js";

const RUNNER = join(process.cwd(), "packages/gateway/src/coding-agents/codex-app-server-runner.mjs");
const PROVIDER = join(process.cwd(), "tests/fixtures/codex-idle-provider.mjs");
const SESSION = "sess_0f1e2d3c-4b5a-4968-8776-655443322110";
const uid = process.getuid!();
const cleanup: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  await Promise.allSettled(cleanup.splice(0).reverse().map((remove) => remove()));
});

async function tempDirectory(prefix: string): Promise<string> {
  const path = await mkdtemp(join("/tmp", prefix));
  cleanup.push(() => rm(path, { recursive: true, force: true }));
  return path;
}

/** A home whose default control socket (QA Main: 131 bytes) cannot be bound. */
async function longHome(): Promise<string> {
  const home = join(await tempDirectory("codex-long-"), "home-".padEnd(64, "h"));
  await mkdir(home, { recursive: true });
  const fallback = codexProviderEventPath(home, SESSION).replace(/\.jsonl$/, ".sock");
  expect(Buffer.byteLength(fallback)).toBeGreaterThan(CODEX_CONTROL_SOCKET_MAX_BYTES);
  return home;
}

/** An XDG_RUNTIME_DIR stand-in: owner-only, like /run/user/<uid>. */
async function runtimeBase(mode = 0o700): Promise<string> {
  const base = await tempDirectory("xdg-");
  await chmod(base, mode);
  return base;
}

async function waitFor(path: string, text: string) {
  for (let attempt = 0; attempt < 250; attempt++) {
    try { if ((await readFile(path, "utf8")).includes(text)) return; }
    catch (error: unknown) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for runner output");
}

async function listen(path: string): Promise<Server> {
  const server = createServer((socket) => socket.end());
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(path, resolve); });
  cleanup.push(() => new Promise((resolve) => server.close(resolve)));
  return server;
}

/** A socket file whose listener was SIGKILLed: nothing accepts on it. */
async function staleSocket(path: string): Promise<void> {
  const child = spawn(process.execPath, ["-e",
    `require("net").createServer().listen(${JSON.stringify(path)}, () => process.stdout.write("ready"))`], { stdio: ["ignore", "pipe", "ignore"] });
  await once(child.stdout, "data");
  child.kill("SIGKILL");
  await once(child, "close");
  expect((await lstat(path)).isSocket()).toBe(true);
}

describe("Codex control socket path", () => {
  it("keeps today's path beside the transcript when it fits", async () => {
    const home = await tempDirectory("codex-short-");
    const path = await codexProviderControlPath(home, SESSION, { env: { XDG_RUNTIME_DIR: await runtimeBase() } });
    expect(path).toBe(join(home, "system", "coding-agents", "provider-events", `${SESSION}.sock`));
  });

  it("uses a private directory under a valid XDG_RUNTIME_DIR for a long home", async () => {
    const home = await longHome();
    const xdg = await runtimeBase();
    const path = await codexProviderControlPath(home, SESSION, { env: { XDG_RUNTIME_DIR: xdg }, create: true });
    expect(path.startsWith(join(xdg, "matrix-codex") + "/")).toBe(true);
    expect(Buffer.byteLength(path)).toBeLessThanOrEqual(CODEX_CONTROL_SOCKET_MAX_BYTES);
    const directory = await lstat(join(xdg, "matrix-codex"));
    expect(directory.mode & 0o777).toBe(0o700);
    // Readers resolve the same path without creating anything.
    await expect(codexProviderControlPath(home, SESSION, { env: { XDG_RUNTIME_DIR: xdg } })).resolves.toBe(path);
  });

  it("falls back to a per-uid temp directory when XDG_RUNTIME_DIR is unset or not owner-only", async () => {
    const home = await longHome();
    const tmpRoot = await tempDirectory("tmp-");
    for (const env of [{}, { XDG_RUNTIME_DIR: await runtimeBase(0o755) }, { XDG_RUNTIME_DIR: "relative/run" }]) {
      const path = await codexProviderControlPath(home, SESSION, { env, tmpRoot, create: true });
      expect(path.startsWith(join(tmpRoot, `matrix-codex-${uid}`) + "/")).toBe(true);
    }
  });

  it("refuses a pre-created runtime directory that is a symlink, foreign-owned or not 0700", async () => {
    const home = await longHome();
    const attacker = await tempDirectory("attacker-");
    await chmod(attacker, 0o700);
    const linked = await tempDirectory("tmp-");
    await symlink(attacker, join(linked, `matrix-codex-${uid}`));
    const loose = await tempDirectory("tmp-");
    await mkdir(join(loose, `matrix-codex-${uid}`), { mode: 0o755 });
    await chmod(join(loose, `matrix-codex-${uid}`), 0o755);
    for (const tmpRoot of [linked, loose]) {
      await expect(codexProviderControlPath(home, SESSION, { env: {}, tmpRoot, create: true }))
        .rejects.toBeInstanceOf(CodexControlPathUnavailable);
    }
    // Owned by this test's uid, so it is foreign to any other uid.
    const xdg = await runtimeBase();
    await codexProviderControlPath(home, SESSION, { env: { XDG_RUNTIME_DIR: xdg }, create: true });
    await expect(assertCodexRunnerControlPath(
      await codexProviderControlPath(home, SESSION, { env: { XDG_RUNTIME_DIR: xdg } }),
      codexProviderEventPath(home, SESSION), { uid: uid + 1 },
    )).rejects.toBeInstanceOf(CodexControlPathUnavailable);
  });

  it("gives two homes on one machine different socket names", async () => {
    const xdg = await runtimeBase();
    const first = await codexProviderControlPath(await longHome(), SESSION, { env: { XDG_RUNTIME_DIR: xdg }, create: true });
    const second = await codexProviderControlPath(await longHome(), SESSION, { env: { XDG_RUNTIME_DIR: xdg }, create: true });
    expect(first).not.toBe(second);
  });

  it("runner validation accepts only the transcript sibling or this session's runtime name", async () => {
    const home = await longHome();
    const shortHome = await tempDirectory("codex-short-");
    const xdg = await runtimeBase();
    const eventPath = codexProviderEventPath(home, SESSION);
    const runtime = await codexProviderControlPath(home, SESSION, { env: { XDG_RUNTIME_DIR: xdg }, create: true });
    await expect(assertCodexRunnerControlPath(runtime, eventPath)).resolves.toBe(runtime);
    const shortEvent = codexProviderEventPath(shortHome, SESSION);
    await expect(assertCodexRunnerControlPath(shortEvent.replace(/\.jsonl$/, ".sock"), shortEvent)).resolves.toBeTruthy();
    const other = await codexProviderControlPath(home, "sess_other", { env: { XDG_RUNTIME_DIR: xdg } });
    for (const refused of [
      undefined, "relative.sock", eventPath.replace(/\.jsonl$/, ".sock"), other, `${runtime}x`,
      `${xdg}/matrix-codex/../matrix-codex/${runtime.split("/").at(-1)!}`,
    ]) {
      await expect(assertCodexRunnerControlPath(refused, eventPath)).rejects.toBeInstanceOf(CodexControlPathUnavailable);
    }
  });

  it("a long home: the runner listens on the short path, the control client round-trips, and exit removes the socket", async () => {
    const home = await longHome();
    const xdg = await runtimeBase();
    const env = { XDG_RUNTIME_DIR: xdg };
    const eventPath = codexProviderEventPath(home, SESSION);
    const controlPath = await codexProviderControlPath(home, SESSION, { env, create: true });
    const config = Buffer.from(JSON.stringify({ prompt: "Small task", controlPath, approvalPolicy: "never", sandbox: "read-only", writableRoots: [home] })).toString("base64");
    const child = spawn(process.execPath, [RUNNER, eventPath, process.version.slice(1), process.execPath, PROVIDER, config],
      { cwd: home, stdio: ["pipe", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    const exited = once(child, "close");
    try {
      await waitFor(eventPath, "turn.completed");
      expect((await lstat(controlPath)).isSocket()).toBe(true);
      expect((await lstat(controlPath)).mode & 0o777).toBe(0o600);
      const client = createCodexControlClient({ homePath: home, controlPath: { env } });
      await expect(client.isExecutionIdle({ sessionId: SESSION, providerThreadId: "native_idle_test" })).resolves.toBe(true);
      await client.hibernate({ sessionId: SESSION, providerThreadId: "native_idle_test", clientRequestId: "req_hibernate_long_home" });
      expect((await exited)[0]).toBe(0);
      await expect(lstat(controlPath)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      await exited;
    }
    expect(stderr).not.toContain("stopped unexpectedly");
  });

  it("the runner refuses a control path it did not receive from the gateway", async () => {
    const home = await longHome();
    const eventPath = codexProviderEventPath(home, SESSION);
    for (const controlPath of [undefined, eventPath.replace(/\.jsonl$/, ".sock")]) {
      const config = Buffer.from(JSON.stringify({ prompt: "Small task", ...(controlPath ? { controlPath } : {}),
        approvalPolicy: "never", sandbox: "read-only", writableRoots: [home] })).toString("base64");
      const child = spawn(process.execPath, [RUNNER, eventPath, process.version.slice(1), process.execPath, PROVIDER, config],
        { cwd: home, stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
      expect((await once(child, "close"))[0]).toBe(1);
      expect(stderr).toContain("Codex app-server runner configuration is invalid.");
      expect(stderr).not.toContain(home);
    }
  });

  it("session deletion removes a killed runner's socket in the runtime directory", async () => {
    const home = await longHome();
    const xdg = await runtimeBase();
    const path = await codexProviderControlPath(home, SESSION, { env: { XDG_RUNTIME_DIR: xdg }, create: true });
    await staleSocket(path);
    await deleteProjectSessionFiles(home, { id: SESSION } as WorkspaceSession, { env: { XDG_RUNTIME_DIR: xdg } });
    await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
    // A home with no runtime directory has nothing to remove there.
    await expect(deleteProjectSessionFiles(home, { id: SESSION } as WorkspaceSession, { env: {}, tmpRoot: await tempDirectory("tmp-") }))
      .resolves.toBeUndefined();
  });

  it("the stale sweep removes dead sockets only, never live, watched or symlinked ones", async () => {
    const home = await longHome();
    const xdg = await runtimeBase();
    const env = { XDG_RUNTIME_DIR: xdg };
    const dead = await codexProviderControlPath(home, "sess_dead", { env, create: true });
    const live = await codexProviderControlPath(home, "sess_live", { env });
    const watched = await codexProviderControlPath(home, "sess_watched", { env });
    await staleSocket(dead);
    await listen(live);
    await staleSocket(watched);
    const linkTarget = join(await tempDirectory("target-"), "target.sock");
    await staleSocket(linkTarget);
    const linked = await codexProviderControlPath(home, "sess_linked", { env });
    await symlink(linkTarget, linked);
    const removed = await sweepCodexControlSocketsForHome({ homePath: home, liveSessionIds: ["sess_watched"], env, now: Date.now() + 120_000 });
    expect(removed).toBe(1);
    await expect(lstat(dead)).rejects.toMatchObject({ code: "ENOENT" });
    for (const kept of [live, watched, linked, linkTarget]) await expect(lstat(kept)).resolves.toBeDefined();
    // Within the bind/listen window a dead socket is left alone.
    const fresh = await codexProviderControlPath(home, "sess_fresh", { env });
    await staleSocket(fresh);
    await expect(sweepCodexControlSocketsForHome({ homePath: home, liveSessionIds: [], env })).resolves.toBe(0);
  });
});
