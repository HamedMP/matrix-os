import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { afterEach, expect, it } from "vitest";
import { bundleTerminalHostAssets } from "../../scripts/build-terminal-generation.mjs";
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
it("bundles persistent host/service/attach/protocol code without mutable package imports", async () => {
  const root = await mkdtemp("/tmp/t7build-"); roots.push(root);
  const metadata = await bundleTerminalHostAssets(process.cwd(), root);
  for (const entry of ["terminal-host.mjs", "terminal-service.mjs", "terminal-io-attach.mjs", "terminal-protocol.mjs", "terminal-claude-session-hook.mjs"]) expect((await readFile(join(root, entry))).length).toBeGreaterThan(100);
  expect(metadata.outputs.every(output => output.imports.every(value => value.external && value.path.startsWith("node:")))).toBe(true);
  expect(metadata.inputs).toContain("packages/gateway/src/coding-agents/managed-launch-wrapper.mjs");
  expect(metadata.inputs).toContain("packages/gateway/src/terminal/hosted-pty.ts");
  expect(metadata.inputs).toContain("packages/gateway/src/terminal/writer-broker.ts");
  expect(metadata.inputs).toContain("packages/gateway/src/terminal/claude-session-hook-entry.ts");

  const socketPath = join(root, "fixture.sock");
  let received = "";
  const broker = createServer(socket => {
    socket.setEncoding("utf8");
    let data = "";
    socket.on("data", chunk => {
      data += chunk;
      if (!data.endsWith("\n")) return;
      received = data;
      socket.end("ok\n");
    });
  });
  await new Promise<void>((resolve, reject) => {
    broker.once("error", reject);
    broker.listen(socketPath, resolve);
  });
  try {
    const nativeSessionId = "e167c027-eaeb-414c-ae73-e66e10625983";
    const transcriptPath = join(root, ".claude", "projects", "fixture", nativeSessionId + ".jsonl");
    for (const locator of ["/tmp/example-transcript.jsonl", transcriptPath]) {
      received = "";
      const child = spawn(process.execPath, [join(root, "terminal-claude-session-hook.mjs")], {
        stdio: ["pipe", "ignore", "ignore"], env: { HOME: root, MATRIX_TERMINAL_ROUTINE_SOCKET: socketPath },
      });
      const exit = new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", resolve);
      });
      child.stdin.end(JSON.stringify({ hook_event_name: "SessionStart", session_id: nativeSessionId, cwd: root,
        source: "startup", transcript_path: locator, session_title: "private fixture title" }));
      expect(await exit).toBe(0);
      expect(JSON.parse(received)).toEqual({
        type: "claude-session-start", observation: { nativeSessionId, cwd: root, ...(locator === transcriptPath ? { transcriptPath } : {}) },
      });
    }
  } finally { broker.close(); }
}, 15000);
