import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AutomaticSwitchRequest } from "../../packages/gateway/src/ai-accounts/switch-events";
import { withClaudeProfileAccounts } from "../../packages/gateway/src/chat/account-switch-claude-profile";
import { createChatAccountSwitchExecutor, type ChatAccountSwitchExecutorDeps } from "../../packages/gateway/src/chat/account-switch-executor";
import { readChatSwitchSourceRun } from "../../packages/gateway/src/chat/account-switch-run";
import { createClaudeProfileConsumer, type ClaudeProfileConsumerOptions } from "../../packages/gateway/src/chat/claude-profile-launch";
import { ChatForkRepository } from "../../packages/gateway/src/chat/fork-repository";
import { CONTINUATION_INSTRUCTION } from "../../packages/gateway/src/chat/handoff-summary";
import { createChatRunAccountProof } from "../../packages/gateway/src/chat/run-account-proof";
import { accountSettings, createChatSwitchWorld, switchCatalog } from "../fixtures/chat-account-switch";
import { claudeProfileWorld } from "../fixtures/claude-profile";

// ENG-771 WS-5 executor. User outcome: when the owner's Claude Max run hits its limit and they
// saved "Switch account", the task continues on their verified work account with the same model,
// in a fresh run on that account's own Claude instance. Faults caught: a switch onto the shared
// login or the source's own instance; one native sign-in counted as two accounts; a work seat
// that is only labelled as one; a profile changed or revoked since the pool chose it; a switch
// that changes the model or escalates modes; the destination inheriting the source session.
const maxId = "11111111-1111-4111-8111-111111111111";
const workId = "22222222-2222-4222-8222-222222222222";
const max = { memberId: maxId, instanceId: "claude_code_max", accountRef: "account_max", kind: "personal_subscription" as const,
  email: "owner@example.test", subscriptionType: "max" };
const work = { memberId: workId, instanceId: "claude_code_work", accountRef: "account_work", kind: "team_seat" as const,
  email: "owner@work.example.test", orgId: "org-work", subscriptionType: "enterprise" };
const catalog = switchCatalog([{ id: "claude_code_default", driverKind: "claude_code" },
  { id: "claude_code_max", driverKind: "claude_code" }, { id: "claude_code_work", driverKind: "claude_code" }]);
for (const instance of catalog.instances) {
  const opus = instance.models.find(model => model.id === "claude-opus-5")!;
  instance.models.push({ ...opus, id: "opus", displayName: "Opus" });
}
const settings = accountSettings({ claude: "owner_claude_profile" });
const root = { kind: "project" as const, projectId: "project_alpha" };

let home: string;
let profiles: Awaited<ReturnType<typeof claudeProfileWorld>>;
let world: Awaited<ReturnType<typeof createChatSwitchWorld>>;

const runtime = { ownerId: "owner_switch", machineId: "machine_fixture", runtimeSlot: "primary" };
function consumer(overrides: Partial<ClaudeProfileConsumerOptions> = {}) {
  return createClaudeProfileConsumer({ enabled: true, runtime,
    resolver: profiles.resolver, readBinding: profiles.readBinding,
    readRunAdmission: async (owner, chatId, runId) => readChatSwitchSourceRun(world.repository.kysely, owner as never, chatId, runId), ...overrides })!;
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "ws5-claude-switch-"));
  profiles = await claudeProfileWorld(home, [max, work], runtime);
  world = await createChatSwitchWorld({ settings, catalog, drivers: ["claude_code"], orchestrator: {
    runAccounts: withClaudeProfileAccounts(createChatRunAccountProof({ getSnapshot: async () => settings }), consumer()) } });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await world.close();
  await rm(home, { recursive: true, force: true });
});

/** A Claude run on the owner's Max instance, in plan/full-access mode, that stopped at its weekly limit. */
async function limitedMaxRun(instanceId = max.instanceId, model = "claude-opus-5") {
  await world.repository.create(world.owner, { id: "chat_source", clientRequestId: "req_chat_source", title: "Parser", projectId: "project_alpha" });
  world.adapters.claude_code!.next.push([
    { type: "state.updated", state: { sessionId: "session_max", model: "claude-opus-5" } },
    { type: "assistant.delta", delta: "Halfway: split the tokenizer." },
    { type: "run.completed", outcome: "failed", error: { code: "run_failed", safeMessage: "Usage limit reached. Wait for reset.", retryable: false },
      accountLimit: { window: "week", resetsAt: null } },
  ]);
  const admitted = await world.orchestrator.admitTurn(world.principal, world.owner, "chat_source", {
    clientRequestId: "req_source_turn", baseRevision: 0, parts: [{ type: "text", text: "Refactor the parser into tokenizer and AST stages." }],
    selection: { instanceId, model }, interactionMode: "plan", permissionMode: "full_access", executionRoot: root,
  });
  await world.settle();
  return admitted.run;
}

function deps(overrides: Partial<ChatAccountSwitchExecutorDeps> = {}): ChatAccountSwitchExecutorDeps {
  const claudeProfiles = consumer();
  return {
    db: world.repository.kysely, fork: new ChatForkRepository(world.repository), catalog: { getCatalog: async () => catalog },
    accounts: withClaudeProfileAccounts(createChatRunAccountProof(world.settings), claudeProfiles), runtimeSlot: "primary",
    admitTurn: (...args) => world.orchestrator.admitTurn(...args), claudeProfiles, ...overrides,
  };
}

const eventId = "6a1f3d5e-2b4c-4d8e-9f01-7a3b5c9d1e2f";
function request(runId: string, fields: Partial<AutomaticSwitchRequest> = {}): AutomaticSwitchRequest {
  return { eventId, sessionRef: `chat:chat_source/${runId}`, fromHarness: "claude", targetHarness: "claude", memberId: workId,
    accountRef: work.accountRef, accountKind: "team_seat", mode: "switch", model: "claude-opus-5", ...fields } as AutomaticSwitchRequest;
}
const forks = async () => (await world.repository.kysely.selectFrom("chats").select("id").execute()).filter((chat) => chat.id !== "chat_source");
const runsOf = (chatId: string) => world.repository.kysely.selectFrom("chat_runs").selectAll().where("chat_id", "=", chatId).execute();

describe("same-model Claude switch between per-account instances", () => {
  it("records the source on its own account and continues once on the verified work instance with the same model", async () => {
    const source = await limitedMaxRun();
    expect((await runsOf("chat_source"))[0]).toMatchObject({
      instance_id: max.instanceId, account_ref: max.accountRef, claude_profile_generation: 1, status: "failed",
    });
    const execute = createChatAccountSwitchExecutor(deps(), world.owner, { chatId: "chat_source", runId: source.id });

    expect(await execute(request(source.id))).toBe(true);
    // The destination instance and run receipt are durable before the switch is reported.
    const [fork] = await forks();
    expect(await runsOf(fork!.id)).toEqual([expect.objectContaining({ instance_id: work.instanceId, account_ref: work.accountRef,
      claude_profile_generation: 1, interaction_mode: "plan", permission_mode: "full_access", runtime_slot: "primary" })]);
    await world.settle();

    const input = world.adapters.claude_code!.inputs.at(-1)!;
    expect(input).toMatchObject({ selection: { instanceId: work.instanceId, model: "claude-opus-5" }, interactionMode: "plan",
      permissionMode: "full_access", executionRoot: "/safe/project" });
    expect(input.resumeState).toBeUndefined();
    expect(input.parts[0]).toEqual({ type: "text", text: CONTINUATION_INSTRUCTION });
    expect((input.parts[1] as { text: string }).text).toContain("Halfway: split the tokenizer.");
    expect((await runsOf("chat_source")).map((run) => run.status)).toEqual(["failed"]);
  }, 30_000);

  it.each([
    ["the source ran on the shared login", "source_unverified", { source: "claude_code_default" }],
    ["the source account was reauthorized after its run", "source_unverified", { staleSource: true }],
    ["the destination's generation changed after the pool chose it", "profile_stale", { stale: true }],
    ["one native sign-in bound to both accounts", "duplicate_identity", { duplicate: true }],
    ["a work seat that is only labelled as one", "profile_ambiguous", { labelled: true }],
    ["a revoked work profile", "no_proving_instance", { revoked: true }],
    ["an unknown work account", "no_proving_instance", { request: { accountRef: "account_unknown" } }],
    ["a different model", "model_unavailable", { request: { model: "claude-sonnet-5" } }],
    ["the same alias could select a different model on the work account", "model_unavailable", { sourceModel: "opus", request: { model: "opus" } }],
    ["a handoff instead of a same-model switch", "same_model_required", { request: { mode: "handoff", model: undefined } }],
    ["a member other than the pool's", "account_kind_mismatch", { request: { memberId: maxId } }],
  ] as const)("refuses %s without creating a run", async (_case, reason, setup: Record<string, unknown>) => {
    const warn = vi.spyOn(console, "warn");
    const source = await limitedMaxRun((setup.source as string | undefined) ?? max.instanceId, setup.sourceModel as string | undefined);
    const workBinding = profiles.bindings.get(work.instanceId)!;
    if (setup.staleSource) profiles.bindings.get(max.instanceId)!.generation = 2;
    if (setup.duplicate) workBinding.principalFingerprint = profiles.bindings.get(max.instanceId)!.principalFingerprint;
    if (setup.revoked) workBinding.revoked = true;
    if (setup.labelled) profiles.statusByDirectory.get(profiles.directories[work.instanceId]!)!.subscriptionType = "max";
    const resolver = setup.stale ? { recheck: profiles.resolver.recheck, resolve: async (r: Parameters<typeof profiles.resolver.resolve>[0]) => {
      workBinding.generation = 2; return profiles.resolver.resolve(r);
    } } : profiles.resolver;
    const claudeProfiles = consumer({ resolver });
    const execute = createChatAccountSwitchExecutor(deps({ claudeProfiles }), world.owner, { chatId: "chat_source", runId: source.id });
    expect(await execute(request(source.id, setup.request as Partial<AutomaticSwitchRequest>))).toBe(false);
    expect(warn).toHaveBeenCalledWith("[chat/account-switch] Continuation refused", expect.objectContaining({ reason }));
    expect(await forks()).toEqual([]);
    expect(world.adapters.claude_code!.inputs).toHaveLength(1);
  }, 30_000);

  it("keeps today's refusal for a work seat when no profile consumer is injected", async () => {
    const source = await limitedMaxRun();
    const warn = vi.spyOn(console, "warn");
    const execute = createChatAccountSwitchExecutor(deps({ claudeProfiles: null }), world.owner, { chatId: "chat_source", runId: source.id });
    expect(await execute(request(source.id))).toBe(false);
    expect(warn).toHaveBeenCalledWith("[chat/account-switch] Continuation refused", { reason: "team_seat_unverifiable", mode: "switch" });
    expect(await forks()).toEqual([]);
  }, 30_000);
});
