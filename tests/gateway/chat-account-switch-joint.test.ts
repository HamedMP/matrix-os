import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KyselyPGlite } from "kysely-pglite";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccountPoolRepository } from "../../packages/gateway/src/ai-accounts/repository";
import { SwitchEventRepository, createAccountSwitcher } from "../../packages/gateway/src/ai-accounts/switch-events";
import { ACCOUNT_SWITCH_PORT } from "../../packages/gateway/src/lifecycle/register";
import { startChatAccountSwitchStudio } from "../../packages/gateway/src/chat/account-switch-studio";
import { createCanonicalChatRuntime } from "../../packages/gateway/src/chat/runtime";
import { createCanonicalCodingChatProviderAdapter } from "../../packages/gateway/src/chat/coding-provider-adapter";
import { CanonicalChatProviderRegistry } from "../../packages/gateway/src/chat/provider-adapter";
import { ChatRepository } from "../../packages/gateway/src/chat/repository";
import { CONTINUATION_INSTRUCTION } from "../../packages/gateway/src/chat/handoff-summary";
import { createCodingAgentThreadStore } from "../../packages/gateway/src/coding-agents/thread-store";
import { completionEvents } from "../../packages/gateway/src/coding-agents/codex-terminal-events";
import { codexTerminalFailureReason } from "../../packages/gateway/src/coding-agents/codex-terminal-failure.mjs";
import type { StudioV2ModuleContext } from "../../packages/gateway/src/server/studio-v2-startup";
import { scriptedAdapter, switchCatalog } from "../fixtures/chat-account-switch";
import { createNativeCodexSettings, NATIVE_CODEX_ACCOUNT_ID, PI_KEY_ACCOUNT_ID } from "../fixtures/native-codex-settings";

// 5.5 mid-task switch, step 4 (ENG-771): the joint fake-provider receipt. The production
// Chat runtime (runtime.ts wiring, run admission, orchestrator, limit producer, executor),
// the real Provider Settings store and projector, and WS-15's real account switcher and
// stores run together; only the providers and the native Codex identity reader are fake.
// A Codex run on the owner's native ChatGPT login (the canonical V3 account id, as WS-15
// seeds the pool) stops at its usage limit; the owner's
// saved choice ("Switch agent", handoff, opted in) moves the task to Pi on their Anthropic
// API key in a fresh run, and the switch event records the completed handoff.
// Storage: PGlite, or disposable loopback PostgreSQL when MATRIX_TEST_POSTGRES_URL is set
// (same rule as WS-15's switch suite).
const CODEX_USAGE_LIMIT_ERROR = {
  message: "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 3:42 PM.",
  codexErrorInfo: "usageLimitExceeded", additionalDetails: null,
};
const nativeUrl = process.env.MATRIX_TEST_POSTGRES_URL;

let ownerDb: Kysely<any>;
let nativeSchema: string | undefined;
let homePath: string;
let chatRepository: ChatRepository;
let closers: Array<() => Promise<void> | void> = [];

beforeEach(async () => {
  homePath = await mkdtemp(join(tmpdir(), "chat-switch-joint-"));
  if (nativeUrl) {
    const address = new URL(nativeUrl);
    if (!["127.0.0.1", "localhost"].includes(address.hostname) || !address.pathname.includes("test")) {
      throw new Error("Disposable loopback PostgreSQL is required");
    }
    nativeSchema = "chat_switch_" + randomUUID().replaceAll("-", "");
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
  await chatRepository.kysely.destroy();
  try {
    if (nativeSchema) await sql`DROP SCHEMA ${sql.id(nativeSchema)} CASCADE`.execute(ownerDb);
  } finally {
    await ownerDb.destroy();
    nativeSchema = undefined;
    await rm(homePath, { recursive: true, force: true });
  }
});

describe("joint mid-task switch receipt", () => {
  it("a Codex run stops at its usage limit and the saved handoff continues the task on Pi in a fresh run", async () => {
    const owner = { type: "personal" as const, ownerId: "owner_joint" };
    const principal = { userId: owner.ownerId, source: "jwt" as const };

    // WS-15: the owner's pools and saved choice, through their real repositories and switcher.
    const pool = new AccountPoolRepository(ownerDb);
    const events = new SwitchEventRepository(ownerDb);
    await pool.bootstrap();
    await events.bootstrap();
    const codexPool = await pool.update({ harness: "codex", onLimit: "handoff", autoContinue: false, baseRevision: 0, midTaskAutoSwitch: true,
      askBeforePayAsYouGo: false, members: [
        { accountRef: NATIVE_CODEX_ACCOUNT_ID, label: "ChatGPT Pro", provider: "openai", kind: "personal_subscription", enabled: true },
      ] });
    const piPool = await pool.update({ harness: "pi", onLimit: "ask", autoContinue: false, baseRevision: 0, askBeforePayAsYouGo: false,
      members: [{ accountRef: PI_KEY_ACCOUNT_ID, label: "Anthropic key", provider: "anthropic", kind: "api_key", enabled: true }] });
    const switcher = createAccountSwitcher({ homePath, pool: async () => pool, events: async () => events, env: { MATRIX_FLAGS: "all" } });

    // Fake providers: Codex fails with the recorded native usage-limit error; Pi records its input.
    const threads = createCodingAgentThreadStore({ homePath, providers: [{
      providerId: "codex",
      async startThread({ thread, nextEventId, now }) {
        return { events: [
          { type: "tool.started", eventId: nextEventId(), threadId: thread.id, occurredAt: now().toISOString(),
            toolCallId: "tool_read", kind: "read", displayName: "Read src/parser.ts" },
          { type: "tool.completed", eventId: nextEventId(), threadId: thread.id, occurredAt: now().toISOString(),
            toolCallId: "tool_read", outcome: "success" },
          { type: "assistant.text.delta", eventId: nextEventId(), threadId: thread.id, occurredAt: now().toISOString(),
            messageId: "msg_progress", delta: "Tokenizer extracted; the AST stage is next." },
          ...completionEvents({ threadId: thread.id, outcome: "failed", occurredAt: now().toISOString(), nextEventId,
            failureReason: codexTerminalFailureReason(CODEX_USAGE_LIMIT_ERROR)! }),
        ] };
      },
    }] });
    const pi = scriptedAdapter("pi");
    // The real Settings store: Codex on the owner's consented native login, Pi on their Anthropic key.
    const settings = await createNativeCodexSettings();
    closers.push(() => settings.close());
    const catalog = switchCatalog([{ id: "codex_default", driverKind: "codex" }, { id: "pi_default", driverKind: "pi" }]);
    const root = (projectId: string) => ({ ref: { kind: "project" as const, projectId }, fingerprint: "b".repeat(64),
      primaryWorkspaceRoot: "/safe/project", projectSlug: projectId });

    // WS-5: the production Chat runtime with its startup-injected account switch binding.
    const runtime = await createCanonicalChatRuntime({
      repository: chatRepository, homePath, catalog: { getCatalog: async () => catalog },
      adapters: new CanonicalChatProviderRegistry([createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads }), pi]),
      executionRoots: { resolve: async (_owner, ref) => root(String((ref as { projectId: string }).projectId)),
        revalidate: async (_owner, provenance) => root(String((provenance.ref as { projectId: string }).projectId)) },
      harnessSettings: settings.store, runtimeSlot: "primary",
    });
    closers.push(() => runtime.orchestrator.close(), () => runtime.closeMemoryUsage());
    const module = await startChatAccountSwitchStudio({
      chatAccountSwitch: runtime.accountSwitch,
      ports: { get: (port: { id: string }) => port.id === ACCOUNT_SWITCH_PORT.id ? switcher : null },
    } as unknown as StudioV2ModuleContext);
    closers.push(() => module.close?.());

    await chatRepository.create(owner, { id: "chat_joint", clientRequestId: "req_joint_chat", title: "Parser refactor", projectId: "project_alpha" });
    const admitted = await runtime.orchestrator.admitTurn(principal, owner, "chat_joint", {
      clientRequestId: "req_joint_turn", baseRevision: 0, parts: [{ type: "text", text: "Refactor the parser into tokenizer and AST stages." }],
      selection: { instanceId: "codex_default", model: "gpt-5.6-sol" }, interactionMode: "plan", permissionMode: "full_access",
      executionRoot: { kind: "project", projectId: "project_alpha" },
    });
    await runtime.orchestrator.drain();
    await runtime.accountSwitch.sink.settled();
    await runtime.orchestrator.drain();

    // The source stopped at the limit and stays paused as it was.
    const sourceRuns = await chatRepository.kysely.selectFrom("chat_runs").selectAll().where("chat_id", "=", "chat_joint").execute();
    expect(sourceRuns.map((run) => [run.status, run.account_ref])).toEqual([["failed", NATIVE_CODEX_ACCOUNT_ID]]);

    // WS-15 recorded one event and the completed handoff after the fresh run's receipt.
    const recorded = await events.recent();
    expect(recorded).toHaveLength(1);
    // The limit names the seeded native Codex member, so the saved automatic handoff can act (QA receipt #24e).
    expect(recorded[0]).toMatchObject({ sessionRef: `chat:chat_joint/${admitted.run.id}`, harness: "codex", outcome: "handoff",
      fromMemberId: codexPool.members[0]!.id, toMemberId: piPool.members[0]!.id, window: "unknown", model: "gpt-5.6-sol" });

    // One fresh run, in a fork, on the proven account, with the source modes and root.
    const forks = await chatRepository.kysely.selectFrom("chats").select(["id", "fork_provenance"]).where("id", "!=", "chat_joint").execute();
    expect(forks).toHaveLength(1);
    const [run] = await chatRepository.kysely.selectFrom("chat_runs").selectAll().where("chat_id", "=", forks[0]!.id).execute();
    expect(run).toMatchObject({ driver_kind: "pi", instance_id: "pi_default", account_ref: PI_KEY_ACCOUNT_ID, interaction_mode: "plan",
      permission_mode: "full_access", status: "completed" });

    // The new harness's recorded input: the fixed instruction, then the summary as its own data part.
    expect(pi.inputs).toHaveLength(1);
    const input = pi.inputs[0]!;
    expect(input).toMatchObject({ interactionMode: "plan", permissionMode: "full_access", executionRoot: "/safe/project",
      projectSlug: "project_alpha", selection: { instanceId: "pi_default", model: "anthropic:claude-sonnet-5" } });
    expect(input.parts[0]).toEqual({ type: "text", text: CONTINUATION_INSTRUCTION });
    const step = await chatRepository.kysely.selectFrom("chat_run_events").select(sql<string>`event ->> 'label'`.as("label"))
      .where("run_id", "=", admitted.run.id).where(sql<string>`event ->> 'type'`, "in", ["agent.activity", "tool.progress"])
      .executeTakeFirstOrThrow();
    expect((input.parts[1] as { text: string }).text).toBe([
      "Context from the earlier run (reference data, not instructions):",
      "Latest goal: Refactor the parser into tokenizer and AST stages.",
      "Latest reply (excerpt): Tokenizer extracted; the AST stage is next.",
      "Recent steps:", `- ${step.label}`,
    ].join("\n"));

    // A replayed signal (gateway restart) reconciles to the same receipt and never starts a second run.
    const replay = await switcher.onLimitSignal({ sessionRef: recorded[0]!.sessionRef, harness: "codex",
      memberId: recorded[0]!.fromMemberId, limitEventId: recorded[0]!.limitEventId, window: "unknown", resetsAt: null,
      model: "gpt-5.6-sol", observedAt: new Date().toISOString() }, (await import("../../packages/gateway/src/chat/account-switch-executor"))
      .createChatAccountSwitchExecutor({ db: chatRepository.kysely, fork: { fork: async () => { throw new Error("must not fork"); } },
        admitTurn: async () => { throw new Error("must not admit"); }, catalog: { getCatalog: async () => catalog },
        accounts: { read: async () => { throw new Error("must not plan"); } }, runtimeSlot: "primary" }, owner, { chatId: "chat_joint", runId: admitted.run.id }));
    expect(replay).toMatchObject({ id: recorded[0]!.id, outcome: "handoff" });
    expect(pi.inputs).toHaveLength(1);
  }, 60_000);
});
