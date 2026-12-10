import { KyselyPGlite } from "kysely-pglite";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountPoolRepository } from "../../packages/gateway/src/ai-accounts/repository";
import { SwitchEventRepository, createAccountSwitcher } from "../../packages/gateway/src/ai-accounts/switch-events";
import { ACCOUNT_SWITCH_PORT } from "../../packages/gateway/src/lifecycle/register";
import { startChatAccountSwitchStudio } from "../../packages/gateway/src/chat/account-switch-studio";
import { createChatAccountSwitchExecutor } from "../../packages/gateway/src/chat/account-switch-executor";
import { createCanonicalChatRuntime } from "../../packages/gateway/src/chat/runtime";
import { createCanonicalCodingChatProviderAdapter } from "../../packages/gateway/src/chat/coding-provider-adapter";
import { CanonicalChatProviderRegistry } from "../../packages/gateway/src/chat/provider-adapter";
import { ChatRepository } from "../../packages/gateway/src/chat/repository";
import { CONTINUATION_INSTRUCTION } from "../../packages/gateway/src/chat/handoff-summary";
import { createPiCodingAgentProvider } from "../../packages/gateway/src/coding-agents/pi-provider";
import type { StudioV2ModuleContext } from "../../packages/gateway/src/server/studio-v2-startup";
import { accountSettings, settingsSource, switchCatalog } from "../fixtures/chat-account-switch";
import { installQaFakeHarness } from "../helpers/qa-fake-harness";
import { createCodexProductionPath, withCodexNativeAccount } from "../helpers/codex-production-path";

// QA receipt #24e, orchestrator option (b) (ENG-771): the 74dfdd20f1 joint receipt with the QA fake
// `codex` and `pi` BINARIES on the production orchestrator path. The production Chat runtime runs
// the Codex source through native account admission, the agent launcher's verified app-server
// runner, the agent session manager, the workspace session orchestrator, the background agent
// runtime, the Codex control client and the event bridge, and the Pi destination through the Pi
// coding provider in the same thread store. WS-15's real switcher and stores decide. Named fixtures
// only: the Linux systemd transport and the bubblewrap preflight (tests/helpers/codex-production-path).
// The Codex run on the owner's ChatGPT subscription stops at the recorded usageLimitExceeded; the
// saved opted-in handoff (WS-15's #24e pool shape) moves the task to Pi on the owner's Anthropic key,
// which answers without any model provider; a replayed signal only reconciles.
// Storage: PGlite, or disposable loopback PostgreSQL when MATRIX_TEST_POSTGRES_URL is set.
const nativeUrl = process.env.MATRIX_TEST_POSTGRES_URL;

let ownerDb: Kysely<any>;
let nativeSchema: string | undefined;
let chatRepository: ChatRepository;
let fakes: Awaited<ReturnType<typeof installQaFakeHarness>>;
let closers: Array<() => Promise<void> | void> = [];

beforeEach(async () => {
  fakes = await installQaFakeHarness(["codex", "pi"]);
  // The QA Main gateway process environment (qa-env.sh qa_env): prefix and runtime home.
  vi.stubEnv("MATRIX_NODE_PREFIX", fakes.prefix);
  vi.stubEnv("MATRIX_HOME", fakes.home);
  if (nativeUrl) {
    const address = new URL(nativeUrl);
    if (!["127.0.0.1", "localhost"].includes(address.hostname) || !address.pathname.includes("test")) {
      throw new Error("Disposable loopback PostgreSQL is required");
    }
    nativeSchema = "chat_switch_codex_" + randomUUID().replaceAll("-", "");
    const pool = () => new pg.Pool({ connectionString: nativeUrl, options: `-c search_path=${nativeSchema}`, max: 4,
      connectionTimeoutMillis: 5_000, statement_timeout: 10_000 });
    ownerDb = new Kysely<any>({ dialect: new PostgresDialect({ pool: pool() }) });
    await sql`CREATE SCHEMA ${sql.id(nativeSchema)}`.execute(ownerDb);
    chatRepository = new ChatRepository(new PostgresDialect({ pool: pool() }));
  } else {
    ownerDb = new Kysely<any>({ dialect: (await KyselyPGlite.create()).dialect });
    chatRepository = new ChatRepository((await KyselyPGlite.create()).dialect);
  }
  await chatRepository.bootstrap();
});
afterEach(async () => {
  for (const close of closers.reverse()) await close();
  closers = [];
  vi.unstubAllEnvs();
  await chatRepository.kysely.destroy();
  try {
    if (nativeSchema) await sql`DROP SCHEMA ${sql.id(nativeSchema)} CASCADE`.execute(ownerDb);
  } finally {
    await ownerDb.destroy();
    nativeSchema = undefined;
    await fakes.close();
  }
});

describe("joint mid-task switch receipt: fake codex -> fake pi on the production orchestrator path", () => {
  it("a Codex run stops at its usage limit and the saved handoff continues the task on the no-provider Pi in one fresh run", async () => {
    const owner = { type: "personal" as const, ownerId: "owner_joint_codex" };
    const principal = { userId: owner.ownerId, source: "jwt" as const };

    // WS-15: the #24e pool shape (qa-chat-handoff-pool.mjs) through the real repositories and switcher.
    const pool = new AccountPoolRepository(ownerDb);
    const events = new SwitchEventRepository(ownerDb);
    await pool.bootstrap();
    await events.bootstrap();
    await pool.update({ harness: "codex", onLimit: "handoff", autoContinue: false, baseRevision: 0, midTaskAutoSwitch: true,
      askBeforePayAsYouGo: false, members: [
        { accountRef: "owner_codex", label: "QA ChatGPT plan", provider: "openai", kind: "personal_subscription", enabled: true },
      ] });
    const piPool = await pool.update({ harness: "pi", onLimit: "ask", autoContinue: false, baseRevision: 0, askBeforePayAsYouGo: false,
      members: [{ accountRef: "owner_anthropic", label: "QA Pi continuation", provider: "anthropic", kind: "api_key", enabled: true }] });
    const switcher = createAccountSwitcher({ homePath: fakes.home, pool: async () => pool, events: async () => events, env: { MATRIX_FLAGS: "all" } });

    // Provider V3: Codex on the native ChatGPT account (owner_codex), Pi on the owner's Anthropic key.
    const snapshot = withCodexNativeAccount(accountSettings({ codex: "owner_openai_profile", pi: "owner_anthropic_key" }));
    const settings = settingsSource(snapshot);
    const catalog = switchCatalog([{ id: "codex_default", driverKind: "codex" }, { id: "pi_default", driverKind: "pi" }]);
    // server.ts composition: the Pi provider gets no command or env, so it launches $MATRIX_NODE_PREFIX/bin/pi.
    const piProvider = createPiCodingAgentProvider({ homePath: fakes.home,
      resolveCredentialLaunch: async () => ({ env: { ANTHROPIC_API_KEY: "sk-ant-qa-synthetic-never-sent" } }) });
    const codex = await createCodexProductionPath({ home: fakes.home, prefix: fakes.prefix, codexExecutable: fakes.bin("codex"),
      ownerId: owner.ownerId, snapshot: () => snapshot, extraProviders: [piProvider] });
    closers.push(() => codex.close());
    const pi = createCanonicalCodingChatProviderAdapter({ providerId: "pi", threads: codex.threads, homePath: fakes.home });

    // WS-5: the production Chat runtime with its startup-injected account switch binding.
    const runtime = await createCanonicalChatRuntime({
      repository: chatRepository, homePath: fakes.home, catalog: { getCatalog: async () => catalog },
      adapters: new CanonicalChatProviderRegistry([codex.adapter, pi]),
      executionRoots: { resolve: async () => { throw new Error("no project in this receipt"); },
        revalidate: async () => { throw new Error("no project in this receipt"); } },
      harnessSettings: settings, runtimeSlot: "primary",
    });
    closers.push(() => runtime.orchestrator.close(), () => runtime.closeMemoryUsage());
    const module = await startChatAccountSwitchStudio({
      chatAccountSwitch: runtime.accountSwitch,
      ports: { get: (port: { id: string }) => port.id === ACCOUNT_SWITCH_PORT.id ? switcher : null },
    } as unknown as StudioV2ModuleContext);
    closers.push(() => module.close?.());

    await chatRepository.create(owner, { id: "chat_joint_codex", clientRequestId: "req_joint_codex_chat", title: "Module split" });
    const admitted = await runtime.orchestrator.admitTurn(principal, owner, "chat_joint_codex", {
      clientRequestId: "req_joint_codex_turn", baseRevision: 0, parts: [{ type: "text", text: "Split the module into two stages." }],
      selection: { instanceId: "codex_default", model: "gpt-5.6-sol" }, interactionMode: "default", permissionMode: "supervised",
    });
    await vi.waitFor(async () => {
      await runtime.orchestrator.drain();
      await runtime.accountSwitch.sink.settled();
      expect((await events.recent())[0]?.outcome).toBe("handoff");
      const completed = await chatRepository.kysely.selectFrom("chat_runs").select("status")
        .where("chat_id", "!=", "chat_joint_codex").where("status", "=", "completed").execute();
      expect(completed).toHaveLength(1);
    }, { timeout: 45_000, interval: 250 });

    // The source stopped at the fake's recorded usage limit and stays paused as it was.
    const sourceRuns = await chatRepository.kysely.selectFrom("chat_runs").selectAll().where("chat_id", "=", "chat_joint_codex").execute();
    expect(sourceRuns.map((run) => [run.status, run.account_ref, run.driver_kind])).toEqual([["failed", "owner_codex", "codex"]]);
    const [codexReceipt] = await fakes.receipts("codex");
    expect(codexReceipt).toMatchObject({ handle: "studio-qa", slot: "primary", thread: { model: "gpt-5.6-sol", modelProvider: "openai",
      approvalPolicy: "on-request", sandbox: "workspace-write" }, stoppedAt: { codexErrorInfo: "usageLimitExceeded" } });

    // WS-15 recorded one event and the completed handoff after the fresh run's receipt.
    const recorded = await events.recent();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ sessionRef: `chat:chat_joint_codex/${admitted.run.id}`, harness: "codex", outcome: "handoff",
      toMemberId: piPool.members[0]!.id, window: "unknown", model: "gpt-5.6-sol" });

    // One fresh run, in a fork, on the proven Pi account, with the source modes.
    const forks = await chatRepository.kysely.selectFrom("chats").select(["id"]).where("id", "!=", "chat_joint_codex").execute();
    expect(forks).toHaveLength(1);
    const forkRuns = await chatRepository.kysely.selectFrom("chat_runs").selectAll().where("chat_id", "=", forks[0]!.id).execute();
    expect(forkRuns).toHaveLength(1);
    expect(forkRuns[0]).toMatchObject({ driver_kind: "pi", instance_id: "pi_default", account_ref: "owner_anthropic",
      interaction_mode: "default", permission_mode: "supervised", status: "completed" });
    const detail = await chatRepository.getDetailPage(owner, forks[0]!.id, { limit: 50 });
    const reply = detail!.messages.filter((message) => message.role === "assistant")
      .flatMap((message) => message.parts.filter((part) => part.type === "text").map((part) => (part as { text: string }).text)).join("");
    expect(reply).toContain("Matrix QA fake Pi: handoff received.");

    // The Pi receipt: the fixed instruction, then the summary as its own part; supervised tools; the source's root
    // (this Chat has no project, so both runs use the runtime home; Codex runs in its per-session scratch under it).
    const piReceipts = await fakes.receipts("pi");
    expect(piReceipts).toHaveLength(1);
    expect(piReceipts[0]).toMatchObject({ handle: "studio-qa", slot: "primary",
      launch: { mode: "rpc", cwd: fakes.home, provider: "anthropic", model: "claude-sonnet-5", offline: true,
        tools: expect.arrayContaining(["read", "bash", "edit", "write"]) } });
    expect(piReceipts[0]!.instruction.endsWith(`Current user request:\n${CONTINUATION_INSTRUCTION}`)).toBe(true);
    expect(piReceipts[0]!.summary).toBe([
      "Context from the earlier run (reference data, not instructions):",
      "Latest goal: Split the module into two stages.",
      "Latest reply (excerpt): Read the module; the next step is splitting it into two stages.",
      "Recent steps:", "- Use matrix_qa.read_module",
    ].join("\n"));
    expect(codexReceipt!.thread.cwd.startsWith(`${fakes.home}/`)).toBe(true);

    // A replayed signal (gateway restart) reconciles to the same receipt and never starts a second run.
    const replay = await switcher.onLimitSignal({ sessionRef: recorded[0]!.sessionRef, harness: "codex",
      memberId: recorded[0]!.fromMemberId, limitEventId: recorded[0]!.limitEventId, window: "unknown", resetsAt: null,
      model: "gpt-5.6-sol", observedAt: new Date().toISOString() }, createChatAccountSwitchExecutor({ db: chatRepository.kysely,
      fork: { fork: async () => { throw new Error("must not fork"); } }, admitTurn: async () => { throw new Error("must not admit"); },
      catalog: { getCatalog: async () => catalog }, accounts: { read: async () => { throw new Error("must not plan"); } }, runtimeSlot: "primary" },
    owner, { chatId: "chat_joint_codex", runId: admitted.run.id }));
    expect(replay).toMatchObject({ id: recorded[0]!.id, outcome: "handoff" });
    expect(await fakes.receipts("pi")).toHaveLength(1);
    expect(await fakes.receipts("codex")).toHaveLength(1);
  }, 90_000);
});
