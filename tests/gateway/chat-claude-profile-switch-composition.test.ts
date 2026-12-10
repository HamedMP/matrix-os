import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccountPoolRepository } from "../../packages/gateway/src/ai-accounts/repository";
import { ClaudePoolBindingRepository, claudePoolInstanceId } from "../../packages/gateway/src/ai-accounts/claude-pool-binding-repository";
import { inspectClaudePoolProfile } from "../../packages/gateway/src/ai-accounts/profile-dirs";
import { createClaudeNativeAccountMetadataReader } from "../../packages/gateway/src/ai-providers/claude-native-account-metadata";
import { SwitchEventRepository, createAccountSwitcher, type AccountSwitchPort, type AutomaticSwitchExecutor } from "../../packages/gateway/src/ai-accounts/switch-events";
import { ACCOUNT_SWITCH_PORT } from "../../packages/gateway/src/lifecycle/register";
import { startChatAccountSwitchStudio } from "../../packages/gateway/src/chat/account-switch-studio";
import { readChatSwitchSourceRun } from "../../packages/gateway/src/chat/account-switch-run";
import { createClaudeChatProviderAdapter } from "../../packages/gateway/src/chat/claude-provider-adapter";
import { createClaudeProfileConsumer } from "../../packages/gateway/src/chat/claude-profile-launch";
import { CONTINUATION_INSTRUCTION } from "../../packages/gateway/src/chat/handoff-summary";
import { CanonicalChatProviderRegistry } from "../../packages/gateway/src/chat/provider-adapter";
import { ChatRepository } from "../../packages/gateway/src/chat/repository";
import { createCanonicalChatRuntime } from "../../packages/gateway/src/chat/runtime";
import type { CanonicalCliSpawn } from "../../packages/gateway/src/chat/cli-process";
import type { StudioV2ModuleContext } from "../../packages/gateway/src/server/studio-v2-startup";
import { createGatewayClaudeProfileServices } from "../../packages/gateway/src/server/claude-profile-services";
import { accountSettings, settingsSource, switchCatalog } from "../fixtures/chat-account-switch";
import { claudeProfileWorld, fakeClaudeChild } from "../fixtures/claude-profile";
import { createAccountTestDatabase } from "./ai-accounts/database-fixture";

// ENG-771 WS-15 "Test order" item 2: WS-5's actual Claude adapter composed with WS-15's resolver,
// account switcher and pool store; only the Claude CLI is fake. User outcome: Hamed's Claude Max
// run hits its weekly limit, his saved "Switch account" choice continues the task on his verified
// work account: same model, project and modes, a fresh Claude session signed in as the work
// account, while the Max chat stays as it was. The negatives each leave the source paused and
// never start Claude as the work account (or start it twice).
const runtime = { ownerId: "owner_hamed", machineId: "machine_fixture", runtimeSlot: "primary" };
const owner = { type: "personal" as const, ownerId: runtime.ownerId };
const principal = { userId: owner.ownerId, source: "jwt" as const };
const catalog = switchCatalog([{ id: "claude_code_default", driverKind: "claude_code" },
  { id: "claude_code_max", driverKind: "claude_code" }, { id: "claude_code_work", driverKind: "claude_code" }]);
const root = (projectId: string) => ({ ref: { kind: "project" as const, projectId }, fingerprint: "c".repeat(64),
  primaryWorkspaceRoot: "/safe/project", projectSlug: projectId });
const WEEKLY_LIMIT = [
  { type: "system", subtype: "init", session_id: "session_max", model: "claude-opus-5" },
  { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Tokenizer extracted; the AST stage is next." } } },
  { type: "result", subtype: "error", is_error: true, result: "You've hit your weekly limit", session_id: "session_max" },
];

let home: string;
let closers: Array<() => Promise<void> | void> = [];
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "ws5-claude-composition-")); });
afterEach(async () => {
  for (const close of closers.reverse()) await close();
  closers = [];
  await rm(home, { recursive: true, force: true });
});

type Options = { optedIn?: boolean; lostAck?: boolean; sourceInstance?: string; prepare?: (scene: Scene) => void; gateOff?: boolean; durable?: boolean };
type Scene = Awaited<ReturnType<typeof claudeProfileWorld>> & { workInstance: string; maxInstance: string;
  rechecks: { counts: Map<string, number>; before?: (n: number, instanceId: string) => void } };

async function scenario(options: Options = {}) {
  const { db: ownerDb, close } = await createAccountTestDatabase();
  closers.push(close);
  const chatRepository = new ChatRepository(ownerDb);
  await chatRepository.bootstrap();

  // WS-15: Hamed's Claude pool (Max, then the work seat) and his saved choice.
  const pool = new AccountPoolRepository(ownerDb);
  const events = new SwitchEventRepository(ownerDb);
  await pool.bootstrap();
  await events.bootstrap();
  const saved = await pool.update({ harness: "claude", onLimit: "switch", autoContinue: false, baseRevision: 0,
    midTaskAutoSwitch: options.optedIn !== false, askBeforePayAsYouGo: true, members: [
      { accountRef: "account_max", label: "Claude Max", provider: "anthropic", kind: "personal_subscription", enabled: true },
      { accountRef: "account_work", label: "Work", provider: "anthropic", kind: "team_seat", enabled: true },
    ] });
  const [maxMember, workMember] = saved.members;
  const switcher = createAccountSwitcher({ homePath: home, pool: async () => pool, events: async () => events, env: { MATRIX_FLAGS: "all" } });

  // Two isolated profiles under WS-15's real resolver, bound to the pool members.
  const maxInstance = options.durable ? claudePoolInstanceId(maxMember!.id) : "claude_code_max";
  const workInstance = options.durable ? claudePoolInstanceId(workMember!.id) : "claude_code_work";
  const profiles = await claudeProfileWorld(home, [
    { memberId: maxMember!.id, instanceId: maxInstance, accountRef: "account_max", kind: "personal_subscription",
      email: "hamed@example.test", subscriptionType: "max" },
    { memberId: workMember!.id, instanceId: workInstance, accountRef: "account_work", kind: "team_seat",
      email: "hamed@work.example.test", orgId: "org-work", subscriptionType: "enterprise" },
  ], runtime);
  const scene: Scene = { ...profiles, workInstance, maxInstance, rechecks: { counts: new Map() } };
  const resolver = { resolve: profiles.resolver.resolve, recheck: async (handle: Parameters<typeof profiles.resolver.recheck>[0]) => {
    const n = (scene.rechecks.counts.get(handle.instanceId) ?? 0) + 1;
    scene.rechecks.counts.set(handle.instanceId, n);
    scene.rechecks.before?.(n, handle.instanceId);
    return profiles.resolver.recheck(handle);
  } };
  let claudeProfiles: ReturnType<typeof createClaudeProfileConsumer>;
  if (options.durable) {
    const repository = new ClaudePoolBindingRepository(ownerDb, runtime, home);
    for (const member of [maxMember!, workMember!]) {
      const isolatedProfile = await inspectClaudePoolProfile(home, member.id);
      if (!isolatedProfile) throw new Error("Missing isolated test profile");
      const readMetadata = createClaudeNativeAccountMetadataReader({
        isolatedProfile, cwd: home, environment: { HOME: home }, executable: "/test/claude", runCommand: profiles.runCommand,
      });
      expect(await repository.bind({ memberId: member.id, baseGeneration: 0, metadata: await readMetadata() })).toMatchObject({ status: "bound" });
    }
    claudeProfiles = createGatewayClaudeProfileServices({ ...runtime, homePath: home, ownerDb, chatDb: chatRepository.kysely,
      isEnabled: async () => options.gateOff !== true, runCommand: profiles.runCommand });
  } else {
    claudeProfiles = createClaudeProfileConsumer({ enabled: options.gateOff !== true, runtime, resolver, readBinding: profiles.readBinding,
      readRunAdmission: (scope, chatId, runId) => readChatSwitchSourceRun(chatRepository.kysely, scope, chatId, runId) });
  }

  // The fake Claude CLI: every account but the work profile is at its weekly limit.
  const maxDir = profiles.directories[maxInstance]!;
  const workDir = profiles.directories[workInstance]!;
  const spawnFn = ((_command, _args, spawnOptions) => fakeClaudeChild(spawnOptions.env.CLAUDE_CONFIG_DIR !== workDir ? WEEKLY_LIMIT : [
    { type: "system", subtype: "init", session_id: "session_work", model: "claude-opus-5" },
    { type: "result", subtype: "success", result: "AST stage done.", session_id: "session_work" },
  ]) as never) as CanonicalCliSpawn;
  const spawns: Array<{ args: string[]; cwd: string; env: Record<string, string> }> = [];
  const recordingSpawn: CanonicalCliSpawn = (command, args, spawnOptions) => {
    spawns.push({ args: [...args], cwd: spawnOptions.cwd, env: { ...spawnOptions.env } });
    return spawnFn(command, args, spawnOptions);
  };
  const claude = createClaudeChatProviderAdapter({ homePath: home, spawnFn: recordingSpawn, claudeProfiles,
    resolveCredentialLaunch: async () => ({ env: { ANTHROPIC_API_KEY: "shared-login-key" } }) });

  const chat = await createCanonicalChatRuntime({
    repository: chatRepository, homePath: home, catalog: { getCatalog: async () => options.durable
      ? switchCatalog([maxInstance, workInstance].map(id => ({ id, driverKind: "claude_code" }))) : catalog },
    adapters: new CanonicalChatProviderRegistry([claude]),
    executionRoots: { resolve: async (_owner, ref) => root(String((ref as { projectId: string }).projectId)),
      revalidate: async (_owner, provenance) => root(String((provenance.ref as { projectId: string }).projectId)) },
    harnessSettings: settingsSource(accountSettings({ claude: "owner_claude_profile" })), runtimeSlot: runtime.runtimeSlot, claudeProfiles,
  });
  closers.push(() => chat.orchestrator.close(), () => chat.closeMemoryUsage());
  // A lost launch acknowledgement: the run is admitted, the response never arrives.
  const lossy = (execute?: AutomaticSwitchExecutor) => execute && Object.assign(async (request: Parameters<AutomaticSwitchExecutor>[0]) => {
    await execute(request);
    throw new Error("connection reset");
  }, { reconcile: execute.reconcile });
  const port: AccountSwitchPort = options.lostAck
    ? { ...switcher, onLimitSignal: (signal, execute) => switcher.onLimitSignal(signal, lossy(execute)) } : switcher;
  const module = await startChatAccountSwitchStudio({ chatAccountSwitch: chat.accountSwitch,
    ports: { get: (id: { id: string }) => id.id === ACCOUNT_SWITCH_PORT.id ? port : null } } as unknown as StudioV2ModuleContext);
  closers.push(() => module.close?.());
  options.prepare?.(scene);

  await chatRepository.create(owner, { id: "chat_parser", clientRequestId: "req_parser_chat", title: "Parser refactor", projectId: "project_alpha" });
  const admitted = await chat.orchestrator.admitTurn(principal, owner, "chat_parser", {
    clientRequestId: "req_parser_turn", baseRevision: 0, parts: [{ type: "text", text: "Refactor the parser into tokenizer and AST stages." }],
    selection: { instanceId: options.sourceInstance ?? maxInstance, model: "claude-opus-5" }, interactionMode: "default",
    permissionMode: "full_access", executionRoot: { kind: "project", projectId: "project_alpha" },
  });
  const settle = async () => { await chat.orchestrator.drain(); await chat.accountSwitch.sink.settled(); await chat.orchestrator.drain(); };
  await settle();

  const runs = (chatId: string) => chatRepository.kysely.selectFrom("chat_runs").selectAll().where("chat_id", "=", chatId).execute();
  const forks = async () => (await chatRepository.kysely.selectFrom("chats").select("id").execute()).filter((row) => row.id !== "chat_parser");
  return { admitted, events, switcher, spawns, maxDir, workDir, runs, forks, settle, workMember: workMember!, scene, chatRepository };
}

describe("Claude Max to a separate work account", () => {
  it("continues the limited task once on the verified work profile with the same model, project and modes", async () => {
    const s = await scenario({ durable: true });

    // The Max run used only the Max profile, stopped at its limit and stays paused.
    expect(s.spawns[0]!.env).toMatchObject({ HOME: s.maxDir, CLAUDE_CONFIG_DIR: s.maxDir });
    expect(await s.runs("chat_parser")).toEqual([expect.objectContaining({ status: "failed", instance_id: s.scene.maxInstance,
      account_ref: "account_max", claude_profile_generation: 1 })]);

    // WS-15 recorded one completed switch to the work member.
    const recorded = await s.events.recent();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ harness: "claude", outcome: "switched", toMemberId: s.workMember.id, model: "claude-opus-5" });

    // Exactly one Claude process ran as the work account: same model, project and modes, a fresh session.
    const work = s.spawns.filter((spawn) => spawn.env.CLAUDE_CONFIG_DIR === s.workDir);
    expect(work).toHaveLength(1);
    expect(s.spawns).toHaveLength(2);
    const [spawn] = work;
    expect(spawn!.env.HOME).toBe(s.workDir);
    expect(spawn!.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(spawn!.cwd).toBe(s.spawns[0]!.cwd);
    for (const flag of ["--model", "--permission-mode", "--settings"]) {
      expect(spawn!.args[spawn!.args.indexOf(flag) + 1]).toBe(s.spawns[0]!.args[s.spawns[0]!.args.indexOf(flag) + 1]);
    }
    expect(spawn!.args).not.toContain("--resume");
    expect(spawn!.args.join(" ")).not.toContain("session_max");

    const [fork] = await s.forks();
    expect(await s.runs(fork!.id)).toEqual([expect.objectContaining({ status: "completed", instance_id: s.scene.workInstance,
      account_ref: "account_work", claude_profile_generation: 1, interaction_mode: "default", permission_mode: "full_access" })]);
    const prompt = await s.chatRepository.kysely.selectFrom("chat_messages").select("parts").where("chat_id", "=", fork!.id)
      .where("role", "=", "user").execute();
    expect(JSON.stringify(prompt)).toContain(CONTINUATION_INSTRUCTION.slice(0, 40));
    expect(JSON.stringify(prompt)).toContain("Tokenizer extracted");
    // The source chat and its Max session remain available.
    expect(await s.runs("chat_parser")).toHaveLength(1);
  }, 60_000);

  it("reconciles a lost launch acknowledgement from the durable receipt and never starts a second run", async () => {
    const s = await scenario({ lostAck: true });
    const [pending] = await s.events.recent();
    expect(s.spawns.filter((spawn) => spawn.env.CLAUDE_CONFIG_DIR === s.workDir)).toHaveLength(1);
    // A replayed signal (gateway restart) recovers the committed receipt instead of dispatching again.
    const replay = await s.switcher.onLimitSignal({ sessionRef: pending!.sessionRef, harness: "claude", memberId: pending!.fromMemberId,
      limitEventId: pending!.limitEventId, window: pending!.window ?? "week", resetsAt: null, model: "claude-opus-5",
      observedAt: new Date().toISOString() }, (await import("../../packages/gateway/src/chat/account-switch-executor"))
      .createChatAccountSwitchExecutor({ db: s.chatRepository.kysely, fork: { fork: async () => { throw new Error("must not fork"); } },
        admitTurn: async () => { throw new Error("must not admit"); }, catalog: { getCatalog: async () => catalog },
        accounts: { read: async () => { throw new Error("must not plan"); } }, runtimeSlot: "primary" }, owner,
        { chatId: "chat_parser", runId: s.admitted.run.id }));
    await s.settle();
    expect(replay).toMatchObject({ id: pending!.id, outcome: "switched", toMemberId: s.workMember.id });
    expect(await s.forks()).toHaveLength(1);
    expect(s.spawns.filter((spawn) => spawn.env.CLAUDE_CONFIG_DIR === s.workDir)).toHaveLength(1);
  }, 60_000);

  it.each([
    ["the owner opted out of mid-task switching", { optedIn: false }],
    ["the source ran on the shared Claude login", { sourceInstance: "claude_code_default" }],
    ["one native sign-in is bound to both accounts", { prepare: (scene: Scene) => {
      scene.bindings.get(scene.workInstance)!.principalFingerprint = scene.bindings.get(scene.maxInstance)!.principalFingerprint;
    } }],
    ["the work seat is only labelled as one", { prepare: (scene: Scene) => {
      scene.statusByDirectory.get(scene.directories[scene.workInstance]!)!.subscriptionType = "max";
    } }],
  ] as const)("never switches when %s", async (_case, options: Options) => {
    const s = await scenario(options);
    expect(s.spawns.filter((spawn) => spawn.env.CLAUDE_CONFIG_DIR === s.workDir)).toEqual([]);
    expect((await s.runs("chat_parser")).map((run) => run.status)).toEqual(["failed"]);
    expect(await s.forks()).toEqual([]);
    expect((await s.events.recent()).map((event) => event.outcome)).not.toContain("switched");
  }, 60_000);

  it("stays on today's launch and never switches while the gate is off, even with a resolver injected", async () => {
    const s = await scenario({ gateOff: true });
    // The pool instance runs exactly as any Claude instance does today: the shared credential path, no profile.
    expect(s.spawns).toHaveLength(1);
    expect(s.spawns[0]!.env).toMatchObject({ ANTHROPIC_API_KEY: "shared-login-key", HOME: home });
    expect(s.spawns[0]!.env).not.toHaveProperty("CLAUDE_CONFIG_DIR");
    expect(s.scene.readBinding).not.toHaveBeenCalled();
    expect(s.scene.runCommand).not.toHaveBeenCalled();
    // Without a proven account the run is unverified, so no switch is offered.
    expect(await s.runs("chat_parser")).toEqual([expect.objectContaining({ status: "failed", account_ref: null })]);
    expect(await s.forks()).toEqual([]);
  }, 60_000);

  // Work-profile rechecks: 1 is the executor's proof, 2 the launch admission, 3 the pre-spawn recheck.
  it.each([
    ["the work profile is revoked after the switch is accepted", (scene: Scene) => {
      scene.rechecks.before = (n, instanceId) => { if (instanceId === scene.workInstance && n === 2) scene.bindings.get(scene.workInstance)!.revoked = true; };
    }],
    ["the work profile's generation changes just before the spawn", (scene: Scene) => {
      scene.rechecks.before = (n, instanceId) => { if (instanceId === scene.workInstance && n === 3) scene.bindings.get(scene.workInstance)!.generation = 2; };
    }],
  ] as const)("fails the continuation safely without starting Claude when %s", async (_case, prepare) => {
    const s = await scenario({ prepare });
    expect(s.spawns.filter((spawn) => spawn.env.CLAUDE_CONFIG_DIR === s.workDir)).toEqual([]);
    const [fork] = await s.forks();
    const [run] = await s.runs(fork!.id);
    expect(run).toMatchObject({ status: "failed", instance_id: "claude_code_work" });
    const recorded = JSON.stringify(await s.chatRepository.kysely.selectFrom("chat_run_events").select("event").where("run_id", "=", run!.id).execute());
    expect(recorded).toContain("provider_unavailable");
    expect(recorded).not.toContain(home);
    expect((await s.runs("chat_parser")).map((source) => source.status)).toEqual(["failed"]);
  }, 60_000);
});
