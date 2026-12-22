import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createAgentLauncher } from "../../packages/gateway/src/agent-launcher.js";
import { codexProviderEventPath } from "../../packages/gateway/src/coding-agents/codex-event-bridge.js";

// Exercises the production app-server runner with the payload shapes that changed in
// Codex 0.170.0 through 0.179.0. The fixture validates requests and notifications
// against each exact schema before asserting the projected Matrix events.
describe("Codex 0.170-0.179 notification compatibility", () => {
  it.each([
    { version: "0.171.0", qualification: "0171", status: "completed" },
    { version: "0.171.0", qualification: "0171", status: "failed" },
    { version: "0.172.0", qualification: "0172", status: "failed" },
    { version: "0.174.0", qualification: "0174", status: "completed" },
    { version: "0.175.0", qualification: "0175", status: "completed" },
    { version: "0.177.4", qualification: "01774", status: "completed" },
    { version: "0.179.0", qualification: "01790", status: "completed" },
    { version: "0.179.0", qualification: "01790", status: "failed" },
  ])("preserves the $version $status outcome and keeps private metadata out of events", async ({ version, qualification, status }) => {
    const home = await mkdtemp("/tmp/codex-0171-runtime-");
    const events = codexProviderEventPath(home, "sess_codex_0171_1");
    const provider = resolve("tests/fixtures/codex-0171-provider.mjs");
    const executable = join(home, "codex");
    await writeFile(executable, `#!/bin/sh
if [ "$1" = --version ]; then
  echo 'codex-cli ${version}'
  exit 0
fi
exec "${process.execPath}" "${provider}" "$@"
`, { mode: 0o700 });
    const launcher = createAgentLauncher({ codexExecutable: executable });
    const launch = await launcher.buildLaunch({
      agent: "codex", cwd: home, providerEventPath: events, prompt: "Compatibility fixture",
      approvalPolicy: "on-request", sandbox: { enabled: true, mode: "workspace-write", writableRoots: [home] },
    });
    const child = spawn(launch.command, launch.args, {
      cwd: launch.cwd, stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        ...launch.env,
        CODEX_FIXTURE_QUALIFICATION: qualification,
        CODEX_0171_FIXTURE_STATUS: status,
      },
    });
    let stderr = "";
    child.stderr.on("data", data => { stderr = (stderr + data.toString()).slice(-4000); });
    const timeout = setTimeout(() => child.kill("SIGTERM"), 8_000);
    try {
      const code = await new Promise<number | null>((resolveClose, reject) => {
        child.once("error", reject);
        child.once("close", resolveClose);
      });
      expect(stderr).not.toContain("codex-0171 fixture rejected");
      expect(code, stderr).toBe(status === "completed" ? 0 : 1);
      const raw = await readFile(events, "utf8");
      expect(raw, stderr).not.toBe("");
      const transcript = raw.trim().split("\n").map(line => JSON.parse(line));
      expect(transcript).toContainEqual(expect.objectContaining({ type: status === "completed" ? "turn.completed" : "turn.failed" }));
      expect(raw).toContain("Safe provider answer.");
      expect(raw).toContain("Use fixture.lookup");
      expect(raw).not.toMatch(/trustedAccess|private-registration-scope|environmentId|private bio policy detail|private spend limit detail/);
      if (["0174", "0175", "01774", "01790"].includes(qualification)) {
        expect(transcript).toContainEqual(expect.objectContaining({
          type: "matrix.codex.artifact.available", providerItemId: "native-image-0174", mimeType: "image/png",
        }));
        expect(raw).not.toMatch(/promptWellbeingResults|private-scored-input|private-wellbeing-label|imageMetadata|private-image-metadata|private-image-source|private-client-turn-id/);
      }
      if (status === "failed") {
        const failed = transcript.find(event => event.type === "turn.failed");
        expect(failed).not.toHaveProperty("failureReason");
      }
      expect(transcript.some(event => event.type === "matrix.codex.approval.requested")).toBe(false);
    } finally {
      clearTimeout(timeout);
      child.kill("SIGTERM");
      await rm(home, { recursive: true, force: true });
    }
  });
});

it("rejects a structured Codex launch when the selected executable is unverified", async () => {
  const launcher = createAgentLauncher({
    runCommand: async () => ({ stdout: "codex-cli 0.168.0", stderr: "" }),
  });
  await expect(launcher.buildLaunch({
    agent: "codex",
    cwd: "/tmp",
    prompt: "Inspect the workspace",
    providerEventPath: "/tmp/unsupported-codex.jsonl",
    sandbox: { enabled: true, mode: "read-only" },
  })).rejects.toThrow("Codex provider version is not verified");
});

it.each([
  { version: "0.175.0", method: "thread/start", reviewer: "user", exit: 0 },
  { version: "0.175.0", method: "thread/resume", reviewer: "user", exit: 0 },
  { version: "0.175.0", method: "thread/resume", reviewer: "auto_review", exit: 1 },
  { version: "0.177.4", method: "thread/start", reviewer: "user", exit: 0 },
  { version: "0.177.4", method: "thread/resume", reviewer: "user", exit: 0 },
  { version: "0.177.4", method: "thread/resume", reviewer: "auto_review", exit: 1 },
  { version: "0.179.0", method: "thread/start", reviewer: "user", exit: 0 },
  { version: "0.179.0", method: "thread/resume", reviewer: "user", exit: 0 },
  { version: "0.179.0", method: "thread/resume", reviewer: "auto_review", exit: 1 },
])("keeps $version approvals in Matrix across $method when Codex reports $reviewer", async ({ version, method, reviewer, exit }) => {
  const home = await mkdtemp("/tmp/codex-0175-reviewer-");
  const executable = join(home, "codex");
  const requestsPath = join(home, "requests.jsonl");
  const eventPath = codexProviderEventPath(home, "sess_codex_0175_reviewer");
  const runner = resolve("packages/gateway/src/coding-agents/codex-app-server-runner.mjs");
  await writeFile(executable, [
    `#!${process.execPath}`,
    "import { appendFile } from 'node:fs/promises';",
    "import { createInterface } from 'node:readline';",
    `if (process.argv.includes('--version')) { console.log('codex-cli ${version}'); process.exit(0); }`,
    "const emit = message => console.log(JSON.stringify(message));",
    `const reviewer = ${JSON.stringify(reviewer)};`,
    `const requestsPath = ${JSON.stringify(requestsPath)};`,
    "for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {",
    "  const message = JSON.parse(line);",
    "  if (message.method === 'initialize') emit({ id: message.id, result: {} });",
    "  if (message.method === 'thread/start' || message.method === 'thread/resume') {",
    "    await appendFile(requestsPath, JSON.stringify(message) + '\\n');",
    "    emit({ id: message.id, result: { thread: { id: 'thread-fixture-0175' }, approvalsReviewer: reviewer } });",
    "  }",
    "  if (message.method === 'turn/start') {",
    "    await appendFile(requestsPath, JSON.stringify(message) + '\\n');",
    "    emit({ id: message.id, result: { turn: { id: 'turn-fixture-0175' } } });",
    "    emit({ method: 'turn/completed', params: { turn: { id: 'turn-fixture-0175', status: 'completed', items: [] } } });",
    "    process.exit(0);",
    "  }",
    "}",
  ].join("\n"), { mode: 0o700 });
  const config = Buffer.from(JSON.stringify({
    prompt: "Check the workspace.",
    ...(method === "thread/resume" ? { providerThreadId: "thread-fixture-0175" } : {}),
    approvalPolicy: "on-request",
    sandbox: "workspace-write",
    writableRoots: [home],
  })).toString("base64");
  const child = spawn(process.execPath, [runner, eventPath, version, executable, config], {
    cwd: home, stdio: ["ignore", "pipe", "pipe"],
  });
  const deadline = setTimeout(() => child.kill("SIGTERM"), 8_000);
  let stderr = "";
  child.stderr.on("data", data => { stderr = (stderr + data).slice(-4_000); });
  try {
    const code = await new Promise<number | null>((resolveClose, reject) => {
      child.once("error", reject);
      child.once("close", resolveClose);
    });
    const requests = (await readFile(requestsPath, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    expect(requests[0]).toMatchObject({ method, params: { approvalsReviewer: "user" } });
    if (reviewer === "user") {
      expect(requests[1]).toMatchObject({ method: "turn/start", params: { approvalsReviewer: "user" } });
    } else {
      expect(requests).toHaveLength(1);
    }
    expect(code, stderr).toBe(exit);
  } finally {
    clearTimeout(deadline);
    child.kill("SIGTERM");
    await rm(home, { recursive: true, force: true });
  }
});
