import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import Ajv from "codex-fixture-ajv";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HarnessLimitSignalSchema } from "@matrix-os/contracts/ai-accounts";
import { accountSettings, createChatSwitchWorld, switchCatalog } from "../fixtures/chat-account-switch";
import { installQaFakeHarness } from "../helpers/qa-fake-harness";
import { createCodexProductionPath, withCodexNativeAccount } from "../helpers/codex-production-path";
import { buildAgentRuntimeEnvironment, createAgentLauncher } from "../../packages/gateway/src/agent-launcher";
import { codexNativeEnvironment } from "../../packages/gateway/src/ai-providers/codex-native-environment";
import { createCodexNativeAccountMetadataReader } from "../../packages/gateway/src/ai-providers/codex-native-account-metadata";
import { createCodexModelCatalogSource } from "../../packages/gateway/src/chat/codex-model-catalog";
import { chatLimitEventId } from "../../packages/gateway/src/chat/account-switch-run";

// QA receipt #24e, orchestrator option (b) (ENG-771): the Codex SOURCE fake. User outcome: on the
// isolated QA runtime, a real Codex Chat run through the production orchestrator path stops at a
// synthetic usage limit and WS-5's producer reports it exactly once, with no provider call.
// Faults caught: a fake that drifts from the verified 0.174 app-server protocol, discovery that no
// longer sees one model and one ChatGPT account, a usage-limit payload the runner no longer turns
// into `usage_limit`, a source run that is not reported or not proven on `owner_codex`.

const RECORDED_USAGE_LIMIT = {
  message: "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 3:42 PM.",
  codexErrorInfo: "usageLimitExceeded", additionalDetails: null,
};
type Fakes = Awaited<ReturnType<typeof installQaFakeHarness>>;
let fakes: Fakes | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  await fakes?.close();
  fakes = undefined;
});

describe("the fake app-server speaks the verified Codex 0.174 protocol", () => {
  it("answers thread/start and turn/start, streams one progress item and one step, then fails with the recorded usage limit", async () => {
    fakes = await installQaFakeHarness(["codex"]);
    const schema = JSON.parse(gunzipSync(readFileSync(resolve(__dirname, "../fixtures/codex-0174/app-server-schema-0174.json.gz"))).toString("utf8"));
    const ajv = new Ajv({ schemaId: "auto", unknownFormats: "ignore", logger: false });
    const check = (name: string) => ajv.compile({ $ref: `#/definitions/${name}`, definitions: schema.definitions });
    const clientRequest = check("ClientRequest"), serverNotification = check("ServerNotification");
    const child = spawn(fakes.bin("codex"), ["-c", 'model_provider="openai"', "app-server"], { env: { ...fakes.env, CODEX_HOME: `${fakes.home}/.codex` } });
    const frames: Array<Record<string, any>> = [];
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => frames.push(JSON.parse(line)));
    const requests = [
      { id: 1, method: "initialize", params: { clientInfo: { name: "matrix-os", title: "Matrix OS", version: "1" }, capabilities: { experimentalApi: true } } },
      { id: 2, method: "thread/start", params: { model: "gpt-5.6-sol", cwd: fakes.project, approvalPolicy: "on-request", sandbox: "workspace-write" } },
    ];
    for (const request of requests) {
      expect(clientRequest(request), ajv.errorsText(clientRequest.errors)).toBe(true);
      child.stdin.write(`${JSON.stringify(request)}\n`);
    }
    await vi.waitFor(() => expect(frames.some((frame) => frame.id === 2)).toBe(true));
    const threadId = frames.find((frame) => frame.id === 2)!.result.thread.id;
    const turn = { id: 3, method: "turn/start", params: { threadId, input: [{ type: "text", text: "Split the module.", text_elements: [] }] } };
    expect(clientRequest(turn), ajv.errorsText(clientRequest.errors)).toBe(true);
    child.stdin.write(`${JSON.stringify(turn)}\n`);
    await vi.waitFor(() => expect(frames.some((frame) => frame.method === "turn/completed")).toBe(true));
    child.stdin.end();
    await new Promise((done) => child.once("close", done));

    const notifications = frames.filter((frame) => typeof frame.method === "string");
    for (const notification of notifications) {
      expect(serverNotification(notification), `${notification.method}: ${ajv.errorsText(serverNotification.errors)}`).toBe(true);
    }
    expect(notifications.map((frame) => frame.method)).toEqual(["item/started", "item/completed", "item/started", "item/completed", "error", "turn/completed"]);
    expect(notifications.find((frame) => frame.method === "error")!.params).toMatchObject({ error: RECORDED_USAGE_LIMIT, willRetry: false, threadId });
    expect(notifications.at(-1)!.params.turn).toMatchObject({ status: "failed", error: RECORDED_USAGE_LIMIT });
    const [receipt] = await fakes.receipts("codex");
    expect(receipt).toMatchObject({ harness: "codex", handle: "studio-qa", mode: "app-server",
      thread: { cwd: fakes.project, approvalPolicy: "on-request", sandbox: "workspace-write" },
      prompt: { text: "Split the module." }, stoppedAt: { kind: "usage_limit", codexErrorInfo: "usageLimitExceeded" } });
  });
});

describe("Codex discovery sees one model and one ChatGPT subscription account", () => {
  it("through the gateway's model catalog, native account reader and agent detection", async () => {
    fakes = await installQaFakeHarness(["codex"]);
    vi.stubEnv("MATRIX_NODE_PREFIX", fakes.prefix);
    const catalog = await createCodexModelCatalogSource({ executable: fakes.bin("codex"), cwd: fakes.home,
      environment: buildAgentRuntimeEnvironment(fakes.home) })({ id: "codex", kind: "codex", availability: "available", authStatus: "unknown", installStatus: "installed" } as never);
    expect(catalog?.models.map((model) => model.id)).toEqual(["gpt-5.6-sol"]);
    const account = await createCodexNativeAccountMetadataReader({ executable: fakes.bin("codex"), cwd: fakes.home,
      environment: codexNativeEnvironment(fakes.home, { PATH: process.env.PATH ?? "", MATRIX_NODE_PREFIX: fakes.prefix }) })({ includeUsage: true });
    expect(account).toMatchObject({ authMethod: "terminal", accountLabel: "qa-codex-limit@studio-qa.invalid" });
    const detected = await createAgentLauncher({ runtimeHome: fakes.home, cwd: fakes.home, codexExecutable: fakes.bin("codex") }).detectAgentCredentials();
    expect(detected.agents.find((agent) => agent.id === "codex")).toMatchObject({ installState: "installed", authState: "ok",
      credentialMode: "chatgpt", workspaceCompatibility: "compatible", version: "codex-cli 0.174.0" });
  }, 30_000);
});

describe("SOURCE: a Codex Chat run through the production orchestrator path stops at the fake's usage limit", () => {
  it("WS-5's producer reports exactly one HarnessLimitSignal for the proven owner_codex account", async () => {
    fakes = await installQaFakeHarness(["codex"]);
    // The QA Main gateway process environment (qa-env.sh qa_env): prefix and runtime home.
    vi.stubEnv("MATRIX_NODE_PREFIX", fakes.prefix);
    vi.stubEnv("MATRIX_HOME", fakes.home);
    const snapshot = withCodexNativeAccount(accountSettings({ codex: "owner_openai_profile" }));
    const port = { onLimitSignal: vi.fn(async () => ({}) as never), findPoolMember: vi.fn(async () => randomUUID()) };
    const executor = vi.fn(async () => false);
    // createChatSwitchWorld's personal owner.
    const codex = await createCodexProductionPath({ home: fakes.home, prefix: fakes.prefix, codexExecutable: fakes.bin("codex"),
      ownerId: "owner_switch", snapshot: () => snapshot });
    const world = await createChatSwitchWorld({ settings: snapshot, catalog: switchCatalog([{ id: "codex_default", driverKind: "codex" }]),
      drivers: [], port: () => port, executorFor: () => () => Object.assign(executor, { reconcile: async () => false }),
      realAdapters: [codex.adapter] });
    try {
      await world.repository.create(world.owner, { id: "chat_qa_codex", clientRequestId: "req_qa_codex", title: "Split the module" });
      const admitted = await world.orchestrator.admitTurn(world.principal, world.owner, "chat_qa_codex", {
        clientRequestId: "req_qa_codex_turn", baseRevision: 0, parts: [{ type: "text", text: "Split the module into two stages." }],
        selection: { instanceId: "codex_default", model: "gpt-5.6-sol" }, interactionMode: "default", permissionMode: "supervised",
      });
      await vi.waitFor(async () => expect((await world.runRow(admitted.run.id)).status).toBe("failed"), { timeout: 30_000, interval: 200 });
      await world.settle();
      expect(await world.runRow(admitted.run.id)).toMatchObject({ status: "failed", account_ref: "owner_codex" });
      expect(port.onLimitSignal).toHaveBeenCalledTimes(1);
      const [signal, execute] = port.onLimitSignal.mock.calls[0] as unknown as [unknown, unknown];
      expect(HarnessLimitSignalSchema.parse(signal)).toMatchObject({ sessionRef: `chat:chat_qa_codex/${admitted.run.id}`, harness: "codex",
        window: "unknown", resetsAt: null, limitEventId: chatLimitEventId(admitted.run.id, "unknown"), model: "gpt-5.6-sol" });
      expect(port.findPoolMember).toHaveBeenCalledWith("codex", "owner_codex");
      expect(execute).toBeDefined();
      const [receipt] = await fakes.receipts("codex");
      expect(receipt).toMatchObject({ harness: "codex", slot: "primary", thread: { modelProvider: "openai", model: "gpt-5.6-sol" },
        stoppedAt: { codexErrorInfo: "usageLimitExceeded" } });
      expect(receipt!.prompt.text).toContain("Split the module into two stages.");
    } finally {
      await codex.close();
      await world.close();
    }
  }, 60_000);
});
