// App AI on the owner's own Codex (ChatGPT) login (spec 2797 → "Models and
// cost reuse what Matrix already has"). Faults caught: the Codex CLI run with
// tools, approvals, the owner's config or a writable sandbox; a platform or
// provider secret reaching the child; a prompt on the command line; a run
// with no deadline or unbounded output; another account's login being used;
// the route offered while the CLI is missing or the account signed out.
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiProviderSnapshotV3, ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { codexExecArgs, createCodexProfileCompletion } from "../../packages/gateway/src/app-ai/codex-profile-completion.js";
import { projectAppAiRoutes } from "../../packages/gateway/src/app-ai/connected-routes.js";
import { createRuntimeAppAi } from "../../packages/gateway/src/app-ai/runtime.js";

const EMAIL = "owner@example.test";
const ROUTE = { harnessId: "harness_codex", accountId: "owner_codex", accessSourceId: "owner_openai_profile", modelId: "provider-default" };

function account(overrides: Record<string, unknown> = {}) {
  return { accountLabel: EMAIL, authMethod: "terminal" as const, checkedAt: new Date(Date.now() - 1_000).toISOString(), staleAfter: new Date(Date.now() + 30_000).toISOString(), ...overrides };
}

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  input = "";
  kill = vi.fn((signal: NodeJS.Signals = "SIGTERM") => {
    if (this.exitCode !== null || this.signalCode !== null) return true;
    this.signalCode = signal;
    setImmediate(() => this.emit("close", null, signal));
    return true;
  });
  constructor() {
    super();
    this.stdin.on("data", (chunk) => { this.input += String(chunk); });
  }
  finish(lines: unknown[], code = 0) {
    for (const line of lines) this.stdout.write(`${typeof line === "string" ? line : JSON.stringify(line)}\n`);
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => {
      this.exitCode = code;
      this.emit("close", code, null);
    });
  }
}

const COMPLETED = [
  { type: "thread.started", thread_id: "t" },
  { type: "item.completed", item: { id: "i", type: "agent_message", text: "A tidy view" } },
  { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } },
];

let homePath: string;
beforeEach(async () => {
  homePath = await mkdtemp(join(tmpdir(), "app-ai-codex-"));
  await mkdir(join(homePath, "system"));
});
afterEach(async () => { await rm(homePath, { recursive: true, force: true }); });

function completion(child: FakeChild, overrides: Partial<Parameters<typeof createCodexProfileCompletion>[0]> = {}) {
  const spawnProcess = vi.fn((_command: string, _args: readonly string[], options: { cwd?: string }) => {
    child.emit("spawned", options.cwd);
    return child as never;
  });
  const readAccount = vi.fn(async () => account());
  const assertReadable = vi.fn(async () => undefined);
  const codex = createCodexProfileCompletion({
    executable: "/opt/matrix/runtime/node/bin/codex", homePath, tempRoot: homePath,
    environment: () => ({ HOME: homePath, CODEX_HOME: join(homePath, ".codex"), PATH: "/usr/bin", OPENAI_API_KEY: "sk-platform", ANTHROPIC_API_KEY: "sk-ant", MATRIX_FUNDED_TOKEN: "secret", UPGRADE_TOKEN: "secret" }),
    readAccount, profileGuard: { assertReadable }, spawnProcess, ...overrides,
  });
  return { codex, spawnProcess, readAccount, assertReadable };
}

describe("Codex login completion", () => {
  it("runs codex exec read-only with no tools, approvals, user config or saved session, and returns the final message", async () => {
    const child = new FakeChild();
    let cwd: string | undefined;
    child.on("spawned", (dir: string) => { cwd = dir; setImmediate(() => child.finish(COMPLETED)); });
    const { codex, spawnProcess, readAccount, assertReadable } = completion(child);
    const text = await codex.generate({ modelId: "provider-default", prompt: "Make my view", accountLabel: EMAIL, signal: AbortSignal.timeout(5_000), revalidate: async () => true });
    expect(text).toBe("A tidy view");
    const [command, args, options] = spawnProcess.mock.calls[0]!;
    expect(command).toBe("/opt/matrix/runtime/node/bin/codex");
    expect(args).toEqual(codexExecArgs("provider-default"));
    expect(args).toEqual(expect.arrayContaining(["--sandbox", "read-only", "--ask-for-approval", "never", "exec", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--json", "--skip-git-repo-check"]));
    expect(args.join(" ")).toContain("--disable shell_tool");
    expect(args).not.toContain("--model");
    expect(args.at(-1)).toBe("-");
    expect(args.join(" ")).not.toContain("Make my view");
    expect(child.input).toBe("Make my view");
    expect(options).toMatchObject({ cwd, stdio: ["pipe", "pipe", "pipe"] });
    expect(Object.keys((options as { env: object }).env).sort()).toEqual(["CODEX_HOME", "HOME", "NO_COLOR", "PATH"]);
    expect(JSON.stringify(options)).not.toMatch(/sk-platform|sk-ant|secret/);
    expect(cwd && existsSync(cwd)).toBe(false);
    expect(readAccount).toHaveBeenCalledWith({ includeUsage: false });
    expect(assertReadable).toHaveBeenCalledWith("codex");
    expect(codexExecArgs("gpt-6")).toEqual(expect.arrayContaining(["--model", "gpt-6"]));
  });

  it("stops the CLI at its deadline", async () => {
    const child = new FakeChild();
    const { codex } = completion(child, { timeoutMs: 50 });
    await expect(codex.generate({ modelId: "provider-default", prompt: "Make my view", accountLabel: EMAIL, signal: AbortSignal.timeout(5_000), revalidate: async () => true })).rejects.toThrow("App AI is unavailable");
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
  });

  it("never runs on another account, a signed-out login or a revoked grant", async () => {
    for (const [observed, granted] of [[account({ accountLabel: "other@example.test" }), true], [null, true], [account({ authMethod: "api_key" }), true], [account(), false]] as const) {
      const child = new FakeChild();
      const { codex, spawnProcess } = completion(child, { readAccount: vi.fn(async () => observed) });
      await expect(codex.generate({ modelId: "provider-default", prompt: "Make my view", accountLabel: EMAIL, signal: AbortSignal.timeout(5_000), revalidate: async () => granted })).rejects.toThrow("App AI is unavailable");
      expect(spawnProcess).not.toHaveBeenCalled();
    }
  });

  it("refuses a failed turn and output past its bound", async () => {
    for (const lines of [[{ type: "turn.failed", error: { message: "x" } }], ["x".repeat(1_100_000)], [COMPLETED[1], { type: "thread.started" }]]) {
      const child = new FakeChild();
      child.on("spawned", () => setImmediate(() => child.finish(lines)));
      const { codex } = completion(child);
      await expect(codex.generate({ modelId: "provider-default", prompt: "Make my view", accountLabel: EMAIL, signal: AbortSignal.timeout(5_000), revalidate: async () => true })).rejects.toThrow("App AI is unavailable");
    }
  });
});

const future = () => new Date(Date.now() + 30_000).toISOString();
function settings(authMethod: "terminal" | "api_key" = "terminal"): ProviderSettingsSnapshot {
  return {
    projectionOf: { contract: "AiProviderSnapshotV3", contractVersion: 3, revision: 1 },
    harnesses: [{ id: "harness_codex", harness: "codex", displayName: "Codex", enabled: true, installState: "installed", authState: "authenticated", connectivity: "online", selectedAccountId: "owner_codex", accessSourceId: "owner_openai_profile", route: { kind: "fixed", providerId: "openai", modelId: "provider-default" } }],
    accessSources: [{ id: "owner_openai_profile", kind: "provider_account", providerId: "openai", accountId: "owner_codex", fundingKind: "owner_account", eligibleModelIds: ["provider-default"], readiness: { state: "ready", staleAfter: future() } }],
    accounts: [{ id: "owner_codex", authState: "authenticated", authMethod, accessSourceId: "owner_openai_profile", lastCheckedAt: new Date().toISOString(), connectionDetails: { email: EMAIL } }],
    modelProviders: [{ id: "openai", displayName: "OpenAI", models: [{ id: "provider-default", displayName: "Selected in Codex", enabled: true }] }],
  } as unknown as ProviderSettingsSnapshot;
}
function canonical(installed = true): AiProviderSnapshotV3 {
  return {
    active: { providerInstanceId: null, accessSourceId: null, modelId: null },
    drivers: [{ id: "codex", installState: installed ? "installed" : "missing" }],
    instances: [{ id: "codex_owner_openai_profile", driverId: "codex", accountId: "owner_codex", accessSourceId: "owner_openai_profile", modelIds: ["provider-default"] }],
    accessSources: [], models: [],
  } as unknown as AiProviderSnapshotV3;
}

describe("the Codex login route", () => {
  it("is offered only when the CLI is installed and the exact login account is authenticated", () => {
    expect(projectAppAiRoutes(settings(), canonical()).routes).toContainEqual(expect.objectContaining({ ...ROUTE, availability: "available" }));
    expect(projectAppAiRoutes(settings("api_key"), canonical()).routes[0]).toMatchObject({ availability: "unavailable", reason: "completion_unavailable" });
    expect(projectAppAiRoutes(settings(), canonical(false)).routes[0]).toMatchObject({ availability: "unavailable" });
    const signedOut = settings();
    (signedOut.accounts[0] as { authState: string }).authState = "unauthenticated";
    expect(projectAppAiRoutes(signedOut, canonical()).routes[0]).toMatchObject({ availability: "unavailable" });
  });

  it("completes through the Codex login, and is unavailable without that completion", async () => {
    await writeFile(join(homePath, "system/app-ai.json"), JSON.stringify({ apps: ["blackboard"] }));
    const readers = { providerSettingsReader: { getSnapshot: vi.fn(async () => settings()) }, providerSnapshotReader: { getSnapshot: vi.fn(async () => canonical()) } };
    const without = createRuntimeAppAi({ homePath, ownerIds: ["owner"], ...readers });
    expect((await without.discover("blackboard", AbortSignal.timeout(5_000))).routes[0]).toMatchObject({ ...ROUTE, availability: "unavailable", reason: "completion_unavailable" });
    const generate = vi.fn(async () => "A tidy view");
    const runtime = createRuntimeAppAi({ homePath, ownerIds: ["owner"], ...readers, codexCompletion: { generate } });
    expect((await runtime.discover("blackboard", AbortSignal.timeout(5_000))).routes[0]).toMatchObject({ ...ROUTE, availability: "available" });
    expect(await runtime.generate({ app: "blackboard", prompt: "Make my view", route: ROUTE }, AbortSignal.timeout(5_000))).toEqual({ text: "A tidy view" });
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ modelId: "provider-default", prompt: "Make my view", accountLabel: EMAIL }));
    const [{ revalidate }] = generate.mock.calls[0] as unknown as [{ revalidate: () => Promise<boolean> }];
    expect(await revalidate()).toBe(true);
    await writeFile(join(homePath, "system/app-ai.json"), JSON.stringify({ apps: [] }));
    expect(await revalidate()).toBe(false);
  });
});
