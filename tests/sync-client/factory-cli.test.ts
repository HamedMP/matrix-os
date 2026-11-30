import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FACTORY_CALLER_PANE_HEADER as CLI_PANE, FACTORY_CALLER_SESSION_HEADER as CLI_SESSION, FACTORY_STAGE_TOKEN_HEADER as CLI_HEADER,
  postFactoryLocal, resolveFactoryStage,
} from "../../packages/sync-client/src/cli/commands/factory.js";
import {
  FACTORY_CALLER_PANE_HEADER as RUNNER_PANE, FACTORY_CALLER_SESSION_HEADER as RUNNER_SESSION, FACTORY_STAGE_TOKEN_HEADER as RUNNER_HEADER,
} from "../../packages/gateway/src/factory/runner/local-routes.js";

const STAGE = "stg_implement001";
const TOKEN = "a".repeat(64);
const SESSION = `matrix-w-${"c".repeat(32)}`;

describe("matrix factory CLI", () => {
  let root: string;
  let env: NodeJS.ProcessEnv;
  let calls: Array<{ url: string; init: RequestInit }>;
  let reply: Response;
  const fetchImpl = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return reply.clone(); }) as unknown as typeof fetch;
  const connection = { gatewayUrl: "http://127.0.0.1:4000", token: "b".repeat(64) };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "factory-cli-"));
    const stageDir = join(root, ".matrix", "factory", STAGE);
    await mkdir(stageDir, { recursive: true });
    await writeFile(join(stageDir, ".token"), `${TOKEN}\n`, { mode: 0o600 });
    env = { MATRIX_FACTORY_STAGE_RUN: STAGE, MATRIX_FACTORY_STAGE_DIR: stageDir, ZELLIJ_SESSION_NAME: SESSION, ZELLIJ_PANE_ID: "7" };
    calls = [];
    reply = Response.json({ ok: true });
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it("uses the same stage token and caller headers as the runner", () => {
    expect(CLI_HEADER).toBe(RUNNER_HEADER);
    expect([CLI_SESSION, CLI_PANE]).toEqual([RUNNER_SESSION, RUNNER_PANE]);
  });

  // Fault detected: the runner binds each call to the stage's own tab, so a CLI that did not say which tab it runs in was refused.
  it("sends the terminal caller identity of its tab, and refuses to run outside a Matrix terminal", async () => {
    await postFactoryLocal("reply", { body: "On it" }, { env, fetchImpl, connection });
    expect(calls[0]!.init.headers).toMatchObject({ [CLI_SESSION]: SESSION, [CLI_PANE]: "7" });
    const outside = { ...env, ZELLIJ_SESSION_NAME: undefined, ZELLIJ_PANE_ID: undefined };
    await expect(postFactoryLocal("reply", { body: "On it" }, { env: outside, fetchImpl, connection })).rejects.toMatchObject({ code: "not_in_stage" });
    expect(calls).toHaveLength(1);
  });

  it("posts each subcommand's body with both tokens and a timeout", async () => {
    await postFactoryLocal("reply", { body: "On it", replyTo: "msg_message0001" }, { env, fetchImpl, connection });
    await postFactoryLocal("ask", { kind: "approve", prompt: "Open the PR?", options: ["Yes", "No"] }, { env, fetchImpl, connection });
    await postFactoryLocal("evidence", { path: "shots/login.png", kind: "screenshot", caption: "Login" }, { env, fetchImpl, connection });
    reply = Response.json({ accepted: false, problems: ["result.json is missing"] });
    expect(await postFactoryLocal("done", {}, { env, fetchImpl, connection })).toEqual({ accepted: false, problems: ["result.json is missing"] });

    expect(calls.map((call) => call.url)).toEqual([
      "http://127.0.0.1:4000/api/factory/local/reply",
      "http://127.0.0.1:4000/api/factory/local/ask",
      "http://127.0.0.1:4000/api/factory/local/evidence",
      "http://127.0.0.1:4000/api/factory/local/done",
    ]);
    expect(calls.map((call) => JSON.parse(String(call.init.body)))).toEqual([
      { stageRunId: STAGE, body: "On it", replyTo: "msg_message0001" },
      { stageRunId: STAGE, kind: "approve", prompt: "Open the PR?", options: ["Yes", "No"] },
      { stageRunId: STAGE, kind: "screenshot", path: "shots/login.png", caption: "Login" },
      { stageRunId: STAGE },
    ]);
    for (const call of calls) {
      expect(call.init.headers).toMatchObject({ authorization: `Bearer ${connection.token}`, [CLI_HEADER]: TOKEN });
      expect(call.init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("refuses oversize text, bad paths and a stage id the caller tries to swap, before any request", async () => {
    await expect(postFactoryLocal("reply", { body: "x".repeat(8 * 1024 + 1) }, { env, fetchImpl, connection })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(postFactoryLocal("ask", { kind: "answer", prompt: "q".repeat(4097) }, { env, fetchImpl, connection })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(postFactoryLocal("ask", { kind: "answer", prompt: "q", options: Array.from({ length: 9 }, (_, i) => `o${i}`) }, { env, fetchImpl, connection })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(postFactoryLocal("evidence", { path: "../../etc/passwd", kind: "file" }, { env, fetchImpl, connection })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(postFactoryLocal("evidence", { path: "/etc/passwd", kind: "file" }, { env, fetchImpl, connection })).rejects.toMatchObject({ code: "invalid_input" });
    await postFactoryLocal("reply", { body: "hi", stageRunId: "stg_someoneelse" }, { env, fetchImpl, connection });
    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0]!.init.body)).stageRunId).toBe(STAGE);
  });

  it("works only inside a stage tab with an owner-only token file", async () => {
    await expect(resolveFactoryStage({})).rejects.toMatchObject({ code: "not_in_stage" });
    await expect(resolveFactoryStage({ ...env, MATRIX_FACTORY_STAGE_DIR: "/tmp/elsewhere" })).rejects.toMatchObject({ code: "not_in_stage" });
    await chmod(join(env.MATRIX_FACTORY_STAGE_DIR!, ".token"), 0o644);
    await expect(resolveFactoryStage(env)).rejects.toMatchObject({ code: "not_in_stage" });
  });

  it("shows fixed copy for gateway errors", async () => {
    reply = Response.json({ error: { code: "forbidden" } }, { status: 403 });
    await expect(postFactoryLocal("reply", { body: "hi" }, { env, fetchImpl, connection })).rejects.toMatchObject({
      code: "forbidden", message: "You do not have access to this factory.",
    });
  });
});

describe("matrix CLI entry point", () => {
  // Fault: `matrix factory` was not registered, so every stage command failed before reaching the gateway.
  it("routes `factory` to the stage commands", async () => {
    const out = await promisify(execFile)(process.execPath, ["--import", "tsx", "packages/sync-client/src/cli/index.ts", "factory", "reply", "hi"], {
      timeout: 20_000, env: { ...process.env, MATRIX_NO_TELEMETRY: "1", MATRIX_FACTORY_STAGE_RUN: "", MATRIX_FACTORY_STAGE_DIR: "" } }).catch((error: { stdout: string; stderr: string }) => error);
    expect(`${out.stdout}${out.stderr}`).toMatch(/inside a factory stage tab/);
  }, 30_000);
});

describe("matrix-factory host wrapper", () => {
  it("runs the bundled CLI's factory command with the arguments unchanged", async () => {
    const { stdout } = await promisify(execFile)("sh", ["distro/customer-vps/host-bin/matrix-factory", "reply", "it's; done"], {
      env: { ...process.env, MATRIX_NODE_BIN: "/bin/echo", MATRIX_APP_DIR: "/opt/app" },
    });
    expect(stdout.trim()).toBe("/opt/app/packages/sync-client/bin/matrix.mjs factory reply it's; done");
  });
});
