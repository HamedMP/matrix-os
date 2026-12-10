import { KyselyPGlite } from "kysely-pglite";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountPoolRepository } from "../../packages/gateway/src/ai-accounts/repository";
import { SwitchEventRepository, createAccountSwitcher } from "../../packages/gateway/src/ai-accounts/switch-events";
import { ACCOUNT_SWITCH_PORT } from "../../packages/gateway/src/lifecycle/register";
import { startChatAccountSwitchStudio } from "../../packages/gateway/src/chat/account-switch-studio";
import { createCanonicalChatRuntime } from "../../packages/gateway/src/chat/runtime";
import { createGatewayClaudeChatRuntime } from "../../packages/gateway/src/chat/claude-native-chat-runtime";
import { createCanonicalCodingChatProviderAdapter } from "../../packages/gateway/src/chat/coding-provider-adapter";
import { CanonicalChatProviderRegistry } from "../../packages/gateway/src/chat/provider-adapter";
import { ChatRepository } from "../../packages/gateway/src/chat/repository";
import { CONTINUATION_INSTRUCTION } from "../../packages/gateway/src/chat/handoff-summary";
import { createPiCodingAgentProvider } from "../../packages/gateway/src/coding-agents/pi-provider";
import { createCodingAgentThreadStore } from "../../packages/gateway/src/coding-agents/thread-store";
import type { StudioV2ModuleContext } from "../../packages/gateway/src/server/studio-v2-startup";
import { accountSettings, settingsSource, switchCatalog } from "../fixtures/chat-account-switch";
import { installQaFakeHarness } from "../helpers/qa-fake-harness";

// QA receipt #24e (ENG-771, Figma 5.5): the 74dfdd20f1 joint receipt with the QA fake harness
// BINARIES instead of in-process fakes. The production Chat runtime, the gateway's Claude runtime
// and the Pi coding adapter spawn the installed fakes as child processes; WS-15's real switcher
// and stores decide. A Claude run on the owner's subscription stops at the fake's weekly usage
// limit; the saved opted-in handoff moves the task to Pi on the owner's Anthropic key, which
// answers without any model provider; the fake's receipt shows the instruction and the summary
// arrived as separate parts. Storage: PGlite, or disposable loopback PostgreSQL when
// MATRIX_TEST_POSTGRES_URL is set (same rule as the joint and WS-15 switch suites).
const nativeUrl = process.env.MATRIX_TEST_POSTGRES_URL;

let ownerDb: Kysely<any>;
let nativeSchema: string | undefined;
let chatRepository: ChatRepository;
let fakes: Awaited<ReturnType<typeof installQaFakeHarness>>;
let closers: Array<() => Promise<void> | void> = [];

beforeEach(async () => {
  fakes = await installQaFakeHarness();
  vi.stubEnv("MATRIX_NODE_PREFIX", fakes.prefix);
  if (nativeUrl) {
    const address = new URL(nativeUrl);
    if (!["127.0.0.1", "localhost"].includes(address.hostname) || !address.pathname.includes("test")) {
      throw new Error("Disposable loopback PostgreSQL is required");
    }
    nativeSchema = "chat_switch_bin_" + randomUUID().replaceAll("-", "");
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

describe("joint mid-task switch receipt with the QA fake harness binaries", () => {
  it("a Claude run stops at the fake's usage limit and the saved handoff continues on the no-provider Pi", async () => {
    const owner = { type: "personal" as const, ownerId: "owner_joint_binaries" };
    const principal = { userId: owner.ownerId, source: "jwt" as const };

    // WS-15: the owner's pools and saved choice, through their real repositories and switcher.
    const pool = new AccountPoolRepository(ownerDb);
    const events = new SwitchEventRepository(ownerDb);
    await pool.bootstrap();
    await events.bootstrap();
    await pool.update({ harness: "claude", onLimit: "handoff", autoContinue: false, baseRevision: 0, midTaskAutoSwitch: true,
      askBeforePayAsYouGo: false, members: [
        { accountRef: "owner_claude_profile", label: "Claude Max (QA)", provider: "anthropic", kind: "personal_subscription", enabled: true },
      ] });
    const piPool = await pool.update({ harness: "pi", onLimit: "ask", autoContinue: false, baseRevision: 0, askBeforePayAsYouGo: false,
      members: [{ accountRef: "owner_anthropic", label: "Anthropic key (QA)", provider: "anthropic", kind: "api_key", enabled: true }] });
    const switcher = createAccountSwitcher({ homePath: fakes.home, pool: async () => pool, events: async () => events, env: { MATRIX_FLAGS: "all" } });

    // The production adapters, launching the installed fakes from the QA prefix.
    const claude = createGatewayClaudeChatRuntime({ homePath: fakes.home, resolveCredentialLaunch: async () => ({ env: {} }) });
    const threads = createCodingAgentThreadStore({ homePath: fakes.home, providers: [createPiCodingAgentProvider({
      homePath: fakes.home, env: { MATRIX_NODE_PREFIX: fakes.prefix, PATH: process.env.PATH ?? "" },
      resolveProjectPath: async () => fakes.project,
      resolveCredentialLaunch: async () => ({ env: { ANTHROPIC_API_KEY: "sk-ant-qa-synthetic-never-sent" } }),
    })] });
    const pi = createCanonicalCodingChatProviderAdapter({ providerId: "pi", threads, homePath: fakes.home });
    const settings = settingsSource(accountSettings({ claude: "owner_claude_profile", pi: "owner_anthropic_key" }));
    const catalog = switchCatalog([{ id: "claude_code_default", driverKind: "claude_code" }, { id: "pi_default", driverKind: "pi" }]);
    const root = (projectId: string) => ({ ref: { kind: "project" as const, projectId }, fingerprint: "e".repeat(64),
      primaryWorkspaceRoot: fakes.project, projectSlug: projectId });

    // WS-5: the production Chat runtime with its startup-injected account switch binding.
    const runtime = await createCanonicalChatRuntime({
      repository: chatRepository, homePath: fakes.home, catalog: { getCatalog: async () => catalog },
      adapters: new CanonicalChatProviderRegistry([claude.adapter, pi]),
      executionRoots: { resolve: async (_owner, ref) => root(String((ref as { projectId: string }).projectId)),
        revalidate: async (_owner, provenance) => root(String((provenance.ref as { projectId: string }).projectId)) },
      harnessSettings: settings, runtimeSlot: "primary",
    });
    closers.push(() => runtime.orchestrator.close(), () => runtime.closeMemoryUsage());
    const module = await startChatAccountSwitchStudio({
      chatAccountSwitch: runtime.accountSwitch,
      ports: { get: (port: { id: string }) => port.id === ACCOUNT_SWITCH_PORT.id ? switcher : null },
    } as unknown as StudioV2ModuleContext);
    closers.push(() => module.close?.());

    await chatRepository.create(owner, { id: "chat_joint_bin", clientRequestId: "req_joint_bin_chat", title: "Module split", projectId: "project_qa" });
    const admitted = await runtime.orchestrator.admitTurn(principal, owner, "chat_joint_bin", {
      clientRequestId: "req_joint_bin_turn", baseRevision: 0, parts: [{ type: "text", text: "Split the module into two stages." }],
      selection: { instanceId: "claude_code_default", model: "claude-sonnet-5" }, interactionMode: "default", permissionMode: "supervised",
      executionRoot: { kind: "project", projectId: "project_qa" },
    });
    // Wait for the source stop, the limit report and the fresh destination run to finish.
    await vi.waitFor(async () => {
      await runtime.orchestrator.drain();
      await runtime.accountSwitch.sink.settled();
      const recorded = await events.recent();
      expect(recorded[0]?.outcome).toBe("handoff");
      const completed = await chatRepository.kysely.selectFrom("chat_runs").select("status")
        .where("chat_id", "!=", "chat_joint_bin").where("status", "=", "completed").execute();
      expect(completed).toHaveLength(1);
    }, { timeout: 30_000, interval: 250 });

    // The source stopped at the fake's limit and stays paused as it was.
    const sourceRuns = await chatRepository.kysely.selectFrom("chat_runs").selectAll().where("chat_id", "=", "chat_joint_bin").execute();
    expect(sourceRuns.map((run) => [run.status, run.account_ref])).toEqual([["failed", "owner_claude_profile"]]);
    const [claudeReceipt] = await fakes.receipts("claude");
    expect(claudeReceipt).toMatchObject({ cwd: fakes.project, stoppedAt: { window: "week" } });

    // WS-15 recorded one event and the completed handoff after the fresh run's receipt.
    const recorded = await events.recent();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ sessionRef: `chat:chat_joint_bin/${admitted.run.id}`, harness: "claude", outcome: "handoff",
      toMemberId: piPool.members[0]!.id, window: "week", resetsAt: claudeReceipt!.stoppedAt.resetsAt, model: "claude-sonnet-5" });

    // One fresh run, in a fork, on the proven account, with the source modes and root.
    const forks = await chatRepository.kysely.selectFrom("chats").select(["id"]).where("id", "!=", "chat_joint_bin").execute();
    expect(forks).toHaveLength(1);
    const [run] = await chatRepository.kysely.selectFrom("chat_runs").selectAll().where("chat_id", "=", forks[0]!.id).execute();
    expect(run).toMatchObject({ driver_kind: "pi", instance_id: "pi_default", account_ref: "owner_anthropic", interaction_mode: "default",
      permission_mode: "supervised", status: "completed" });

    // The no-provider Pi answered, and its receipt shows the two parts it received.
    const detail = await chatRepository.getDetailPage(owner, forks[0]!.id, { limit: 50 });
    const reply = detail!.messages.filter((message) => message.role === "assistant")
      .flatMap((message) => message.parts.filter((part) => part.type === "text").map((part) => (part as { text: string }).text)).join("");
    expect(reply).toContain("Matrix QA fake Pi: handoff received.");
    const piReceipts = await fakes.receipts("pi");
    expect(piReceipts).toHaveLength(1);
    expect(piReceipts[0]).toMatchObject({ launch: { mode: "rpc", cwd: fakes.project, provider: "anthropic", model: "claude-sonnet-5" } });
    // A fork's prompt carries the forked history as reference data first, then the current request:
    // the fixed instruction, with the summary after it as its own part.
    expect(piReceipts[0]!.instruction).toMatch(/^The following JSON contains conversation reference material\./);
    expect(piReceipts[0]!.instruction.endsWith(`Current user request:\n${CONTINUATION_INSTRUCTION}`)).toBe(true);
    expect(piReceipts[0]!.summary).toMatch(/^Context from the earlier run \(reference data, not instructions\):\nLatest goal: Split the module into two stages\./);
    expect(piReceipts[0]!.summary).toContain("Recent steps:");
  }, 60_000);
});
