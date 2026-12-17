// The source-checkout runtime (MATRIX_TERMINAL_RUNTIME_DEV=1) on a real herdr-core:
// create, type, read, rename and end a terminal through the runtime socket the
// gateway uses (spec 2772 A2 / E1). Runs the real service entrypoint.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TerminalRuntimeSocketClient } from "../../packages/terminal-runtime/src/socket-client.js";
import { createScratchCore, realHcOrSkip, type ScratchCore } from "./helpers/real-hc.js";

const { hc, skip } = realHcOrSkip();
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function until<T>(check: () => Promise<T | undefined | false>, label: string, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

async function startDevRuntime(core: ScratchCore): Promise<{ client: TerminalRuntimeSocketClient; child: ChildProcess; homePath: string }> {
  const homePath = join(core.root, "matrix-home");
  await mkdir(homePath, { recursive: true });
  const socketPath = join(core.root, "rt.sock");
  const child = spawn(process.execPath, ["--conditions=development", "--import", "tsx", "packages/terminal-runtime/src/service.ts"], {
    cwd: process.cwd(),
    env: {
      ...core.env,
      MATRIX_TERMINAL_RUNTIME_DEV: "1",
      MATRIX_TERMINAL_ENGINE: "herdr",
      MATRIX_HOME: homePath,
      MATRIX_TERMINAL_RUNTIME_SOCKET: socketPath,
      MATRIX_HERDR_CORE_BIN: core.hc,
      MATRIX_HERDR_DEV_SESSION: core.env.HC_SESSION,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr?.on("data", (chunk) => { stderr += chunk; });
  cleanups.push(async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((done) => { const t = setTimeout(done, 3_000); child.once("exit", () => { clearTimeout(t); done(undefined); }); });
    }
  });
  await until(async () => existsSync(socketPath) || (child.exitCode !== null && Promise.reject(new Error(stderr))), "runtime socket", 30_000);
  return { client: new TerminalRuntimeSocketClient({ socketPath, timeoutMs: 10_000 }), child, homePath };
}

describe.skipIf(skip)("herdr dev runtime end to end", () => {
  it("create, type, rename, read, end on herdr via the runtime socket", async () => {
    const core = await createScratchCore(hc!);
    cleanups.push(() => core.dispose());
    const { client } = await startDevRuntime(core);

    await expect(client.engineStatus()).resolves.toMatchObject({ engine: "herdr", herdr: { ready: true } });
    const workspace = await client.ensureWorkspace();
    const tab = await client.createTab(workspace.id, { name: "dev shell", cwd: "" });
    const ref = { workspaceId: workspace.id, tabId: tab.id };

    let output = "";
    let attached = false;
    const stream = client.attach({
      ref, viewerId: "test-viewer", mode: "hard", size: { cols: 100, rows: 30 },
      onFrame: (frame) => {
        if (frame.type === "attached") attached = true;
        if (frame.type === "output") output += frame.data;
      },
      onClose: () => undefined,
      onError: () => undefined,
    });
    cleanups.push(async () => stream.close());
    await until(async () => attached, "attached");
    stream.send({ type: "input", terminalRef: ref, data: "echo matrix-$((40+2))\r" });
    await until(async () => output.includes("matrix-42"), "command output");

    const current = (await client.listWorkspaces())[0]!.tabs.find((t) => t.id === tab.id)!;
    const renamed = await client.renameTab(ref, { name: "renamed", baseRevision: current.revision });
    expect(renamed.name).toBe("renamed");
    const capture = await client.captureScreen(ref, 50);
    expect(JSON.stringify(capture)).toContain("matrix-42");

    // Herdr really runs it: the core lists a Matrix-labelled terminal.
    const listed = await core.hcJson(["ls"]) as { terminals: Array<{ address: string }> };
    expect(listed.terminals).toHaveLength(1);

    stream.close();
    await client.terminateTab(ref, tab.incarnation);
    await until(async () => ((await core.hcJson(["ls"])) as { terminals: unknown[] }).terminals.length === 0, "terminal ended");
  }, 90_000);

  it("deleting a tab whose program already exited removes its finished terminal from the core", async () => {
    const core = await createScratchCore(hc!);
    cleanups.push(() => core.dispose());
    const { client } = await startDevRuntime(core);
    const workspace = await client.ensureWorkspace();
    const tab = await client.createTab(workspace.id, { name: "short", cwd: "" });
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    let attached = false;
    let viewerExit: number | null | undefined;
    const stream = client.attach({
      ref, viewerId: "test-viewer", mode: "hard", size: { cols: 100, rows: 30 },
      onFrame: (frame) => {
        if (frame.type === "attached") attached = true;
        if (frame.type === "exit") viewerExit = frame.exitCode;
      },
      onClose: () => undefined,
      onError: () => undefined,
    });
    cleanups.push(async () => stream.close());
    await until(async () => attached, "attached");
    stream.send({ type: "input", terminalRef: ref, data: "exit 3\r" });
    const exited = await until(async () => {
      const current = (await client.listWorkspaces()).find((w) => w.id === workspace.id)?.tabs.find((t) => t.id === tab.id);
      return current?.status === "exited" && current;
    }, "tab exited");
    // The shell's own exit code is saved and shown to the viewer (Codex review of #4094, P1-3).
    expect([exited.exitCode, viewerExit]).toEqual([3, 3]);
    // The core keeps a finished terminal and its output until it is removed.
    expect(((await core.hcJson(["ls", "--all"])) as { terminals: unknown[] }).terminals).toHaveLength(1);

    stream.close();
    await client.deleteTab(ref);
    await until(async () => ((await core.hcJson(["ls", "--all"])) as { terminals: unknown[] }).terminals.length === 0, "finished terminal removed");
  }, 90_000);
});
