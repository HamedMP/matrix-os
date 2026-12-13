import { spawnSync } from "node:child_process";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HarnessLimitSignalSchema } from "@matrix-os/contracts/ai-accounts";
import { accountSettings, createChatSwitchWorld, switchCatalog } from "../fixtures/chat-account-switch";
import { FAKE_HARNESS_SOURCE, installQaFakeHarness, runInstaller, writeQaHandle } from "../helpers/qa-fake-harness";
import { createGatewayClaudeChatRuntime } from "../../packages/gateway/src/chat/claude-native-chat-runtime";
import { createCanonicalCodingChatProviderAdapter } from "../../packages/gateway/src/chat/coding-provider-adapter";
import { CONTINUATION_INSTRUCTION } from "../../packages/gateway/src/chat/handoff-summary";
import { createNativeCodingModelCatalogSource } from "../../packages/gateway/src/chat/native-coding-model-catalog";
import { chatLimitEventId } from "../../packages/gateway/src/chat/account-switch-run";
import { createPiCodingAgentProvider } from "../../packages/gateway/src/coding-agents/pi-provider";
import { createCodingAgentThreadStore } from "../../packages/gateway/src/coding-agents/thread-store";
import { createGenericHarnessModelCatalogReader } from "../../packages/gateway/src/ai-providers/generic-harness-model-catalog";
import { readClaudeModelInventory } from "../../packages/kernel/src/claude-model-inventory";

// QA receipt #24e (ENG-771, Figma 5.5): the fake Chat harness binaries. User outcome: on the
// isolated QA runtime, a real Chat run on Claude stops at a synthetic usage limit that WS-5's
// producer recognises, and a no-provider Pi answers the saved handoff, with no paid or real limit.
// Faults caught: a fake that runs outside the QA runtime (wrong home, prefix, handle or slot, or a
// repo/copied file); an installer that writes into a shared prefix or replaces a real harness; a
// fake that ships in a host bundle or opens the network; a limit shape the producer no longer
// recognises; a destination that does not answer through the real Pi adapter or loses the summary.
// Every adapter here is production code spawning the installed binaries as child processes.

type Fakes = Awaited<ReturnType<typeof installQaFakeHarness>>;
let fakes: Fakes | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  await fakes?.close();
  fakes = undefined;
});

function run(command: string, args: string[], env: Record<string, string>) {
  return spawnSync(command, args, { env, encoding: "utf8", timeout: 10_000 });
}

describe("ingress guard: the fakes run only on the QA runtime", () => {
  it.each(["claude", "codex", "pi"] as const)("%s answers on the QA runtime it was installed for", async (harness) => {
    fakes = await installQaFakeHarness();
    const result = run(fakes.bin(harness), ["--version"], fakes.env);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe({ claude: "0.0.1 (Claude Code)\n", codex: "codex-cli 0.174.0\n", pi: "0.99.2\n" }[harness]);
  });

  it.each(["claude", "codex", "pi"] as const)("%s refuses every launch that is not the QA runtime, before any stdout", async (harness) => {
    fakes = await installQaFakeHarness();
    const other = join(fakes.root, "devhome-other");
    await writeQaHandle(other);
    const copied = join(fakes.root, "copied");
    await cp(join(fakes.prefix, "lib"), copied, { recursive: true });
    const refusals: Array<[string, string, string[], Record<string, string>]> = [
      ["an unregistered home, even one naming the QA handle", fakes.bin(harness), ["--version"], { ...fakes.env, HOME: other }],
      ["no node prefix", fakes.bin(harness), ["--version"], { HOME: fakes.home, PATH: process.env.PATH ?? "" }],
      ["another node prefix", fakes.bin(harness), ["--version"], { ...fakes.env, MATRIX_NODE_PREFIX: fakes.root }],
      ["another handle", fakes.bin(harness), ["--version"], { ...fakes.env, MATRIX_HANDLE: "studio-dev" }],
      ["another runtime slot", fakes.bin(harness), ["--version"], { ...fakes.env, MATRIX_RUNTIME_SLOT: "owned-9a7e0001" }],
      ["another MATRIX_HOME", fakes.bin(harness), ["--version"], { ...fakes.env, MATRIX_HOME: other }],
      ["the repository copy", process.execPath, [join(FAKE_HARNESS_SOURCE, `${harness}.mjs`), "--version"], fakes.env],
      ["a copied install", process.execPath, [join(copied, "matrix-qa-fake-harness", `${harness}.mjs`), "--version"], fakes.env],
    ];
    for (const [label, command, args, env] of refusals) {
      const result = run(command, args, env);
      expect({ label, status: result.status, stdout: result.stdout }).toEqual({ label, status: 78, stdout: "" });
      expect(result.stderr).toContain("refused");
    }
    // A QA home whose handle changed (another runtime took the directory) is refused too.
    await writeQaHandle(fakes.home, "studio-dev");
    expect(run(fakes.bin(harness), ["--version"], fakes.env)).toMatchObject({ status: 78, stdout: "" });
  });

  it("the matching slot and handle, when a launch carries them, are accepted", async () => {
    fakes = await installQaFakeHarness();
    const result = run(fakes.bin("pi"), ["--version"], { ...fakes.env, MATRIX_HANDLE: "studio-qa", MATRIX_RUNTIME_SLOT: "primary", MATRIX_HOME: fakes.home });
    expect(result.status).toBe(0);
    // The gateway's own probes (the Codex event bridge's version check) carry the gateway process
    // environment: the OS HOME, with MATRIX_HOME naming the QA runtime.
    const gatewayProbe = run(fakes.bin("codex"), ["--version"], { ...fakes.env, HOME: "/home/someone", MATRIX_HOME: fakes.home,
      MATRIX_HANDLE: "studio-qa", MATRIX_RUNTIME_SLOT: "primary" });
    expect(gatewayProbe).toMatchObject({ status: 0, stdout: "codex-cli 0.174.0\n" });
  });
});

describe("installer: the QA runtime's own prefix only", () => {
  it("refuses a home that is not a QA home, a global prefix and replacing a real harness", async () => {
    fakes = await installQaFakeHarness();
    const notQa = join(fakes.root, "devhome");
    await writeQaHandle(notQa, "studio-dev");
    expect(runInstaller(["install", "--prefix", fakes.prefix, "--home", `${notQa}=primary`]).status).toBe(2);

    const globalPrefix = join(fakes.root, "global-node");
    await mkdir(join(globalPrefix, "lib", "node_modules", "npm"), { recursive: true });
    const global = runInstaller(["install", "--prefix", globalPrefix, "--home", `${fakes.home}=primary`]);
    expect(global.status).toBe(2);
    expect(global.stderr).toContain("shared or global prefix");

    const withRealPi = join(fakes.root, "with-real-pi");
    await mkdir(join(withRealPi, "bin"), { recursive: true });
    await writeFile(join(withRealPi, "bin", "pi"), "#!/bin/sh\necho real pi\n", { mode: 0o755 });
    const clobber = runInstaller(["install", "--prefix", withRealPi, "--home", `${fakes.home}=primary`]);
    expect(clobber.status).toBe(2);
    expect(await readFile(join(withRealPi, "bin", "pi"), "utf8")).toBe("#!/bin/sh\necho real pi\n");
  });

  it("uninstall removes only what it installed", async () => {
    fakes = await installQaFakeHarness();
    await writeFile(join(fakes.prefix, "bin", "opencode"), "#!/bin/sh\necho real opencode\n", { mode: 0o755 });
    expect(JSON.parse(runInstaller(["status", "--prefix", fakes.prefix]).stdout).bins).toEqual({ claude: "qa-fake", codex: "qa-fake", pi: "qa-fake" });
    expect(runInstaller(["uninstall", "--prefix", fakes.prefix]).status).toBe(0);
    expect(JSON.parse(runInstaller(["status", "--prefix", fakes.prefix]).stdout)).toMatchObject({
      bins: { claude: "absent", codex: "absent", pi: "absent" }, identity: null });
    expect(await readFile(join(fakes.prefix, "bin", "opencode"), "utf8")).toBe("#!/bin/sh\necho real opencode\n");
  });
});

describe("the fakes stay QA-only", () => {
  it("open no network, spawn nothing and read no credentials", async () => {
    for (const file of ["claude.mjs", "codex.mjs", "pi.mjs", "qa-guard.mjs", "qa-receipt.mjs"]) {
      // Code only: the files' comments explain what they never read.
      const source = (await readFile(join(FAKE_HARNESS_SOURCE, file), "utf8")).split("\n")
        .filter((line) => !line.trimStart().startsWith("//")).join("\n");
      const imports = [...source.matchAll(/^import .* from "([^"]+)";$/gm)].map((match) => match[1]);
      expect(imports.every((name) => ["node:crypto", "node:fs", "node:path", "node:url", "node:readline",
        "./qa-guard.mjs", "./qa-receipt.mjs"].includes(name!)), `${file} imports ${imports.join(", ")}`).toBe(true);
      // `cli_auth_credentials_store` is a config/read answer key, not a file read.
      expect(source.replaceAll("cli_auth_credentials_store", "")).not.toMatch(
        /fetch\(|node:(net|http|https|dgram|tls|child_process)|API_KEY|AUTH_TOKEN|credentials|auth\.json|CODEX_HOME/);
      expect([...source.matchAll(/env\.([A-Z_]+)/g)].map((match) => match[1])
        .every((name) => ["HOME", "MATRIX_NODE_PREFIX", "MATRIX_HANDLE", "MATRIX_RUNTIME_SLOT", "MATRIX_HOME"].includes(name!))).toBe(true);
    }
  });

  it("never reach a host bundle", async () => {
    const script = await readFile(resolve(__dirname, "../../scripts/build-host-bundle.sh"), "utf8");
    // Scripts are staged file by file; the whole scripts/ tree is never copied.
    expect(script).not.toMatch(/cp -a "\$ROOT_DIR\/scripts\/?"/);
    expect(script).not.toMatch(/^\s*(cp|install|rsync)\b.*scripts\/qa/m);
    expect(script).toContain('if [ -e "$STAGE_DIR/app/scripts/qa" ] || grep -rqs "matrix-qa-fake-harness" "$STAGE_DIR/app/scripts" "$STAGE_DIR/bin"');
  });
});

describe("model discovery reports one model per fake", () => {
  it("Claude's SDK initialize lists exactly one model", async () => {
    fakes = await installQaFakeHarness();
    const models = await readClaudeModelInventory({ executable: fakes.bin("claude"), cwd: fakes.home, env: fakes.env,
      signal: AbortSignal.timeout(10_000) });
    expect(models).toEqual([expect.objectContaining({ value: "claude-sonnet-5", displayName: "Claude Sonnet 5" })]);
  });

  it("Pi's model table lists exactly one model for Chat and for Settings", async () => {
    fakes = await installQaFakeHarness();
    vi.stubEnv("MATRIX_NODE_PREFIX", fakes.prefix);
    const chat = await createNativeCodingModelCatalogSource({ homePath: fakes.home, env: { MATRIX_NODE_PREFIX: fakes.prefix } })(
      { id: "pi", kind: "pi", availability: "available" } as never);
    expect(chat?.models.map((model) => model.id)).toEqual(["anthropic:claude-sonnet-5"]);
    const settings = await createGenericHarnessModelCatalogReader({ homePath: fakes.home, enabledHarnesses: ["pi"] }).getCatalog();
    expect(settings.failures).toEqual([]);
    expect(settings.providers.flatMap((provider) => provider.models.map((model) => model.id))).toEqual(["anthropic:claude-sonnet-5"]);
  });
});

describe("SOURCE: the real Claude adapter stops at the fake's usage limit", () => {
  it("WS-5's producer reports exactly one weekly HarnessLimitSignal for the proven account", async () => {
    fakes = await installQaFakeHarness();
    vi.stubEnv("MATRIX_NODE_PREFIX", fakes.prefix);
    const port = { onLimitSignal: vi.fn(async () => ({}) as never), findPoolMember: vi.fn(async () => randomUUID()) };
    const executor = vi.fn(async () => false);
    const claude = createGatewayClaudeChatRuntime({ homePath: fakes.home, resolveCredentialLaunch: async () => ({ env: {} }) });
    const root = { ref: { kind: "project" as const, projectId: "project_qa" }, fingerprint: "c".repeat(64),
      primaryWorkspaceRoot: fakes.project, projectSlug: "project_qa" };
    const world = await createChatSwitchWorld({
      settings: accountSettings({ claude: "owner_claude_profile" }),
      catalog: switchCatalog([{ id: "claude_code_default", driverKind: "claude_code" }]),
      drivers: [], realAdapters: [claude.adapter], port: () => port,
      executorFor: () => () => Object.assign(executor, { reconcile: async () => false }),
      orchestrator: { executionRoots: { resolve: async () => root, revalidate: async () => root } },
    });
    try {
      await world.repository.create(world.owner, { id: "chat_qa_source", clientRequestId: "req_qa_source", title: "Split the module" });
      const admitted = await world.orchestrator.admitTurn(world.principal, world.owner, "chat_qa_source", {
        clientRequestId: "req_qa_source_turn", baseRevision: 0, parts: [{ type: "text", text: "Split the module into two stages." }],
        selection: { instanceId: "claude_code_default", model: "claude-sonnet-5" }, interactionMode: "default",
        permissionMode: "supervised", executionRoot: root.ref,
      });
      await vi.waitFor(async () => expect((await world.runRow(admitted.run.id)).status).toBe("failed"), { timeout: 20_000 });
      await world.settle();

      expect(await world.runRow(admitted.run.id)).toMatchObject({ status: "failed", account_ref: "owner_claude_profile" });
      expect(port.onLimitSignal).toHaveBeenCalledTimes(1);
      const [signal, execute] = port.onLimitSignal.mock.calls[0] as unknown as [unknown, unknown];
      const [receipt] = await fakes.receipts("claude");
      expect(HarnessLimitSignalSchema.parse(signal)).toMatchObject({
        sessionRef: `chat:chat_qa_source/${admitted.run.id}`, harness: "claude", window: "week",
        resetsAt: receipt!.stoppedAt.resetsAt, limitEventId: chatLimitEventId(admitted.run.id, "week"), model: "claude-sonnet-5",
      });
      expect(port.findPoolMember).toHaveBeenCalledWith("claude", "owner_claude_profile");
      expect(execute).toBeDefined();
      // The fake ran as a child of the real adapter, in the run's root, with the run's prompt.
      expect(receipt).toMatchObject({ harness: "claude", handle: "studio-qa", slot: "primary", mode: "stream-json",
        cwd: fakes.project, model: "claude-sonnet-5", stoppedAt: { kind: "weekly_limit", window: "week" } });
      expect(receipt!.prompt.text).toContain("Split the module into two stages.");
    } finally {
      await world.close();
    }
  }, 40_000);

  it("a refused fake fails the run without a limit report or a receipt", async () => {
    fakes = await installQaFakeHarness();
    vi.stubEnv("MATRIX_NODE_PREFIX", fakes.prefix);
    await writeQaHandle(fakes.home, "studio-dev");
    const port = { onLimitSignal: vi.fn(async () => ({}) as never), findPoolMember: vi.fn(async () => null) };
    const claude = createGatewayClaudeChatRuntime({ homePath: fakes.home, resolveCredentialLaunch: async () => ({ env: {} }) });
    const root = { ref: { kind: "project" as const, projectId: "project_qa" }, fingerprint: "c".repeat(64),
      primaryWorkspaceRoot: fakes.project, projectSlug: "project_qa" };
    const world = await createChatSwitchWorld({
      settings: accountSettings({ claude: "owner_claude_profile" }),
      catalog: switchCatalog([{ id: "claude_code_default", driverKind: "claude_code" }]),
      drivers: [], realAdapters: [claude.adapter], port: () => port,
      orchestrator: { executionRoots: { resolve: async () => root, revalidate: async () => root } },
    });
    try {
      await world.repository.create(world.owner, { id: "chat_qa_refused", clientRequestId: "req_qa_refused", title: "Refused" });
      const admitted = await world.orchestrator.admitTurn(world.principal, world.owner, "chat_qa_refused", {
        clientRequestId: "req_qa_refused_turn", baseRevision: 0, parts: [{ type: "text", text: "Anything." }],
        selection: { instanceId: "claude_code_default", model: "claude-sonnet-5" }, interactionMode: "default",
        permissionMode: "supervised", executionRoot: root.ref,
      });
      await vi.waitFor(async () => expect((await world.runRow(admitted.run.id)).status).toBe("failed"), { timeout: 20_000 });
      await world.settle();
      expect(port.onLimitSignal).not.toHaveBeenCalled();
      expect(await fakes.receipts("claude")).toEqual([]);
    } finally {
      await world.close();
    }
  }, 40_000);
});

describe("DESTINATION: the real Pi adapter runs the no-provider fake", () => {
  it("answers with the fixed reply and records the instruction and the separate summary", async () => {
    fakes = await installQaFakeHarness();
    const syntheticKey = "sk-ant-qa-synthetic-never-sent";
    const threads = createCodingAgentThreadStore({ homePath: fakes.home, providers: [createPiCodingAgentProvider({
      homePath: fakes.home, env: { MATRIX_NODE_PREFIX: fakes.prefix, PATH: process.env.PATH ?? "" },
      resolveProjectPath: async () => fakes!.project,
      resolveCredentialLaunch: async () => ({ env: { ANTHROPIC_API_KEY: syntheticKey } }),
    })] });
    const pi = createCanonicalCodingChatProviderAdapter({ providerId: "pi", threads, homePath: fakes.home });
    const root = { ref: { kind: "project" as const, projectId: "project_qa" }, fingerprint: "d".repeat(64),
      primaryWorkspaceRoot: fakes.project, projectSlug: "project_qa" };
    const world = await createChatSwitchWorld({
      settings: accountSettings({ pi: "owner_anthropic_key" }),
      catalog: switchCatalog([{ id: "pi_default", driverKind: "pi" }]),
      drivers: [], realAdapters: [pi],
      orchestrator: { executionRoots: { resolve: async () => root, revalidate: async () => root } },
    });
    const summary = ["Context from the earlier run (reference data, not instructions):",
      "Latest goal: Split the module into two stages.", "Recent steps:", "- Read README.md"].join("\n");
    try {
      await world.repository.create(world.owner, { id: "chat_qa_destination", clientRequestId: "req_qa_dest", title: "Continue" });
      const admitted = await world.orchestrator.admitTurn(world.principal, world.owner, "chat_qa_destination", {
        clientRequestId: "req_qa_dest_turn", baseRevision: 0,
        parts: [{ type: "text", text: CONTINUATION_INSTRUCTION }, { type: "text", text: summary }],
        selection: { instanceId: "pi_default", model: "anthropic:claude-sonnet-5" }, interactionMode: "default",
        permissionMode: "supervised", executionRoot: root.ref,
      });
      await vi.waitFor(async () => expect((await world.runRow(admitted.run.id)).status).toBe("completed"), { timeout: 20_000 });
      await world.settle();

      expect(await world.runRow(admitted.run.id)).toMatchObject({ status: "completed", account_ref: "owner_anthropic" });
      const detail = await world.repository.getDetailPage(world.owner, "chat_qa_destination", { limit: 50 });
      const replies = detail!.messages.filter((message) => message.role === "assistant")
        .flatMap((message) => message.parts.filter((part) => part.type === "text").map((part) => (part as { text: string }).text));
      expect(replies.join("")).toContain("Matrix QA fake Pi: handoff received.");
      const receipts = await fakes.receipts("pi");
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ harness: "pi", handle: "studio-qa", slot: "primary", turn: 1,
        instruction: CONTINUATION_INSTRUCTION, summary,
        launch: { mode: "rpc", cwd: fakes.project, provider: "anthropic", model: "claude-sonnet-5", offline: true } });
      expect(JSON.stringify(receipts[0])).not.toContain(syntheticKey);
    } finally {
      await world.close();
    }
  }, 40_000);
});
