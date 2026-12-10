import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CanonicalChatRun } from "@matrix-os/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClaudeChatProviderAdapter } from "../../packages/gateway/src/chat/claude-provider-adapter";
import { createClaudeProfileConsumer, type ClaudeProfileConsumerOptions } from "../../packages/gateway/src/chat/claude-profile-launch";
import { observeClaudeGmailRoute } from "../../packages/gateway/src/chat/claude-gmail-route";
import { createMatrixMcpCapabilityRegistry } from "../../packages/gateway/src/chat/matrix-mcp-launch";
import type { CanonicalProviderRunInput } from "../../packages/gateway/src/chat/provider-adapter";
import { claudeProfileWorld, fakeClaudeDriver, profileRuntime } from "../fixtures/claude-profile";

// ENG-771 WS-5 launch adapter. User outcome: a Claude Chat on a per-account pool instance runs
// Claude Code signed in as exactly that account, and nothing else. Faults caught: a launch that
// inherits the shared login or an ambient key; a profile taken from anything but WS-15's resolver;
// a profile that changed after admission still launching; a refusal leaking a path; recovery or
// Gmail riding on a profile route; and any change to today's launch while the gate is off.
const workId = "22222222-2222-4222-8222-222222222222";
const member = { memberId: workId, instanceId: "claude_code_work", accountRef: "account_work", kind: "team_seat" as const,
  email: "work@example.test", orgId: "org-work", subscriptionType: "enterprise" };
let home: string;
let world: Awaited<ReturnType<typeof claudeProfileWorld>>;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "ws5-claude-profile-launch-"));
  world = await claudeProfileWorld(home, [member]);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

const input = (instanceId = member.instanceId, runId = "run_work"): CanonicalProviderRunInput => ({
  owner: { type: "personal", ownerId: profileRuntime.ownerId }, chatId: "chat_work", turnId: "cturn_work", runId,
  prompt: "continue the parser", parts: [{ type: "text", text: "continue the parser" }],
  selection: { instanceId, model: "claude-opus-5" }, interactionMode: "default", permissionMode: "auto_accept_edits",
  executionRoot: "/safe/project", signal: new AbortController().signal,
});

function consumer(overrides: Partial<ClaudeProfileConsumerOptions> = {}, accountRef = member.accountRef) {
  return createClaudeProfileConsumer({ enabled: true, runtime: profileRuntime, resolver: world.resolver, readBinding: world.readBinding,
    readRunAdmission: async (_owner, _chatId, runId) => runId === "run_work"
      ? { instanceId: member.instanceId, accountRef, claudeProfileGeneration: 1 } : null,
    ...overrides });
}

const ownerCredential = (async () => ({ env: { ANTHROPIC_API_KEY: "owner-shared-key", CLAUDE_CONFIG_DIR: "/home/matrix/home/.claude",
  HOME: "/home/matrix/home", CLAUDE_CODE_OAUTH_TOKEN: "owner-oauth" } }));

async function collect(events: AsyncIterable<unknown>) { const out: any[] = []; for await (const event of events) out.push(event); return out; }

describe("per-account Claude launch", () => {
  it("runs the pool instance with only its verified profile as HOME and CLAUDE_CONFIG_DIR", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "ambient-key");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "ambient-token");
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "ambient-oauth");
    vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "x-ambient: 1");
    vi.stubEnv("CLAUDE_CONFIG_DIR", "/ambient/claude");
    vi.stubEnv("NODE_OPTIONS", "--require /ambient/hook.js");
    const spawnFn = fakeClaudeDriver();
    const resolveCredentialLaunch = vi.fn(ownerCredential);
    const adapter = createClaudeChatProviderAdapter({ homePath: home, spawnFn, resolveCredentialLaunch, claudeProfiles: consumer(),
      matrixMcpCapabilityIssuer: createMatrixMcpCapabilityRegistry({ configuredOwnerId: profileRuntime.ownerId }) });
    const before = await readdir(world.directories[member.instanceId]!);

    const events = await collect(adapter.start(input()));

    expect(events.at(-1)).toEqual({ type: "run.completed", outcome: "completed" });
    expect(spawnFn).toHaveBeenCalledOnce();
    const [, args, options] = spawnFn.mock.calls[0]!;
    const profile = world.directories[member.instanceId]!;
    expect(options.env.HOME).toBe(profile);
    expect(options.env.CLAUDE_CONFIG_DIR).toBe(profile);
    expect(options.env.MATRIX_HOME).toBe(home);
    for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_CUSTOM_HEADERS", "NODE_OPTIONS"]) {
      expect(options.env).not.toHaveProperty(name);
    }
    expect(JSON.stringify(options.env)).not.toMatch(/ambient|owner-shared|owner-oauth/);
    expect(resolveCredentialLaunch).not.toHaveBeenCalled();
    // The per-launch Matrix tool config stays with this launch, never in the profile.
    expect(args[args.indexOf("--mcp-config") + 1]).toContain("matrix-integrations");
    expect(await readdir(profile)).toEqual(before);
    // Same project and modes as any other launch.
    expect(options.cwd).toBe("/safe/project");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
    expect(args[args.indexOf("--model") + 1]).toBe("claude-opus-5");
  });

  it("rechecks immediately before spawning and fails safely when the profile changed after admission", async () => {
    let rechecks = 0;
    const resolver = { resolve: world.resolver.resolve, recheck: async (handle: Parameters<typeof world.resolver.recheck>[0]) => {
      // Admission's recheck passes; the account is revoked before the pre-spawn recheck.
      if (++rechecks === 2) world.bindings.get(member.instanceId)!.revoked = true;
      return world.resolver.recheck(handle);
    } };
    const spawnFn = fakeClaudeDriver();
    const adapter = createClaudeChatProviderAdapter({ homePath: home, spawnFn, claudeProfiles: consumer({ resolver }) });

    const events = await collect(adapter.start(input()));

    expect(rechecks).toBe(2);
    expect(spawnFn).not.toHaveBeenCalled();
    const completed = events.at(-1);
    expect(completed).toMatchObject({ type: "run.completed", outcome: "failed", error: { code: "provider_unavailable", retryable: false } });
    expect(JSON.stringify(events)).not.toContain(home);
  });

  it.each([
    ["a run admitted on another account", () => consumer({}, "account_other")],
    ["a run with no admission record", () => consumer({ readRunAdmission: async () => null })],
    ["an admission record for another instance", () => consumer({ readRunAdmission: async () => ({
      instanceId: "claude_code_other", accountRef: member.accountRef, claudeProfileGeneration: 1,
    }) })],
    ["a binding read that fails", () => consumer({ readBinding: async () => { throw new Error("connection refused at /var/run/db"); } })],
  ])("refuses %s before any process starts", async (_case, claudeProfiles) => {
    const spawnFn = fakeClaudeDriver();
    const adapter = createClaudeChatProviderAdapter({ homePath: home, spawnFn, resolveCredentialLaunch: ownerCredential,
      claudeProfiles: claudeProfiles() });
    const events = await collect(adapter.start(input()));
    expect(spawnFn).not.toHaveBeenCalled();
    expect(events).toEqual([{ type: "run.completed", outcome: "failed", error: expect.objectContaining({ code: "provider_unavailable" }) }]);
    expect(JSON.stringify(events)).not.toMatch(/var\/run|connection refused/);
  });

  it("refuses a run admitted before the account was reauthorized", async () => {
    world.bindings.get(member.instanceId)!.generation = 2;
    await expect(consumer()!.admitLaunch({ ...input(), instanceId: member.instanceId })).rejects.toMatchObject({ reason: "stale" });
  });

  it("refuses a historical run with no recorded profile generation", async () => {
    const profiles = consumer({ readRunAdmission: async () => ({
      instanceId: member.instanceId, accountRef: member.accountRef, claudeProfileGeneration: null,
    }) });
    await expect(profiles!.admitLaunch({ ...input(), instanceId: member.instanceId })).rejects.toMatchObject({ reason: "stale" });
  });

  it("never falls back to the shared login for a pool instance without a binding", async () => {
    world.bindings.delete(member.instanceId);
    const spawnFn = fakeClaudeDriver();
    const resolveCredentialLaunch = vi.fn(ownerCredential);
    const adapter = createClaudeChatProviderAdapter({ homePath: home, spawnFn, resolveCredentialLaunch, claudeProfiles: consumer() });
    const events = await collect(adapter.start(input()));
    expect(spawnFn).not.toHaveBeenCalled();
    expect(resolveCredentialLaunch).not.toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({ outcome: "failed", error: { code: "provider_unavailable" } });
  });

  it("refuses a profile whose native sign-in no longer matches the bound account", async () => {
    world.statusByDirectory.set(world.directories[member.instanceId]!, { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty",
      configDirectory: world.directories[member.instanceId], email: "someone-else@example.test", orgId: "org-work", subscriptionType: "enterprise" });
    const spawnFn = fakeClaudeDriver();
    const adapter = createClaudeChatProviderAdapter({ homePath: home, spawnFn, claudeProfiles: consumer() });
    const events = await collect(adapter.start(input()));
    expect(spawnFn).not.toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({ outcome: "failed", error: { code: "provider_unavailable" } });
  });

  it("refuses a project setup interview on a pool instance instead of running it on the shared login", async () => {
    const spawnFn = fakeClaudeDriver();
    const resolveCredentialLaunch = vi.fn(ownerCredential);
    const adapter = createClaudeChatProviderAdapter({ homePath: home, spawnFn, resolveCredentialLaunch, claudeProfiles: consumer() });
    const events = await collect(adapter.start({ ...input(), interactionMode: "review", permissionMode: "supervised",
      context: { version: 1, requestHash: "a".repeat(64), chats: [], projectSetupDraft: { revision: 1, mode: "interview" } } }));
    expect(spawnFn).not.toHaveBeenCalled();
    expect(resolveCredentialLaunch).not.toHaveBeenCalled();
    expect(events).toEqual([{ type: "run.completed", outcome: "failed", error: expect.objectContaining({ code: "provider_unavailable" }) }]);
  });

  it("keeps the shared Claude instance on today's launch", async () => {
    const withConsumer = fakeClaudeDriver();
    const without = fakeClaudeDriver();
    await collect(createClaudeChatProviderAdapter({ homePath: home, spawnFn: withConsumer, resolveCredentialLaunch: ownerCredential,
      claudeProfiles: consumer() }).start(input("claude_code_default")));
    await collect(createClaudeChatProviderAdapter({ homePath: home, spawnFn: without, resolveCredentialLaunch: ownerCredential })
      .start(input("claude_code_default")));
    expect(withConsumer.mock.calls).toEqual(without.mock.calls);
    expect(world.readBinding).not.toHaveBeenCalled();
  });

  it("never launches a persisted isolated instance on the shared login while profile switching is disabled", async () => {
    const spawnFn = fakeClaudeDriver();
    const resolveCredentialLaunch = vi.fn(ownerCredential);
    const adapter = createClaudeChatProviderAdapter({ homePath: home, spawnFn, resolveCredentialLaunch });
    const events = await collect(adapter.start(input("claude_code_pool_" + workId.replaceAll("-", ""))));
    expect(events.at(-1)).toMatchObject({ outcome: "failed", error: { code: "provider_unavailable" } });
    expect(spawnFn).not.toHaveBeenCalled();
    expect(resolveCredentialLaunch).not.toHaveBeenCalled();
  });
});

describe("native session identity", () => {
  const sessionFor = (profile?: { instanceId: string; generation: number }) => ({ sessionId: "session_source", model: "claude-opus-5",
    ...(profile ? { profile } : {}) });

  it.each([
    ["the source account's instance", sessionFor({ instanceId: "claude_code_max", generation: 1 })],
    ["an earlier generation of this profile", sessionFor({ instanceId: member.instanceId, generation: 0 })],
    ["the shared login", sessionFor()],
  ])("starts a fresh session instead of resuming %s", async (_case, resumeState) => {
    const spawnFn = fakeClaudeDriver();
    const events = await collect(createClaudeChatProviderAdapter({ homePath: home, spawnFn, claudeProfiles: consumer() })
      .resume!({ ...input(), resumeState }));
    const [, args] = spawnFn.mock.calls[0]!;
    expect(args).not.toContain("--resume");
    expect(args).not.toContain("session_source");
    // The new native session is recorded under this run's instance and generation.
    expect(events.find(event => event.type === "state.updated")).toEqual({ type: "state.updated",
      state: { sessionId: "session_fresh", model: "claude-opus-5", profile: { instanceId: member.instanceId, generation: 1 } } });
  });

  it("resumes its own native session for the same instance and generation", async () => {
    const spawnFn = fakeClaudeDriver();
    await collect(createClaudeChatProviderAdapter({ homePath: home, spawnFn, claudeProfiles: consumer() })
      .resume!({ ...input(), resumeState: sessionFor({ instanceId: member.instanceId, generation: 1 }) }));
    const [, args] = spawnFn.mock.calls[0]!;
    expect(args[args.indexOf("--resume") + 1]).toBe("session_source");
  });

  it("passes the run's instance and generation to the native session pool", async () => {
    const runTurn = vi.fn(async (turn: any) => {
      turn.onStart?.(async () => {}, vi.fn(), { pause() {}, resume() {} }, { ready() {} });
      turn.onStdout(Buffer.from(`${JSON.stringify({ type: "result", subtype: "success", result: "done", session_id: "session_fresh" })}\n`));
      turn.onSettled?.();
    });
    const nativeSessions = { runTurn, retainedVersion: vi.fn(), hasProtectedSession: vi.fn(() => false), setScheduledHandler: vi.fn(),
      retireIdle: vi.fn(async () => {}), cancel: vi.fn(async () => {}), close: vi.fn(async () => {}) };
    await collect(createClaudeChatProviderAdapter({ homePath: home, spawnFn: fakeClaudeDriver(), claudeProfiles: consumer(),
      nativeSessions: nativeSessions as never, resolveNativeProtocol: async () => ({ command: "/qualified/claude", qualified: true }) })
      .start(input()));
    expect(runTurn).toHaveBeenCalledOnce();
    expect(runTurn.mock.calls[0]![0]).toMatchObject({ profile: { instanceId: member.instanceId, generation: 1 }, schedulingAllowed: false,
      env: { HOME: world.directories[member.instanceId], CLAUDE_CONFIG_DIR: world.directories[member.instanceId] } });
  });

  it("does not change a shared-login session's state", async () => {
    const spawnFn = fakeClaudeDriver();
    const events = await collect(createClaudeChatProviderAdapter({ homePath: home, spawnFn, resolveCredentialLaunch: ownerCredential })
      .resume!({ ...input("claude_code_default"), resumeState: sessionFor() }));
    expect(spawnFn.mock.calls[0]![1]).toContain("--resume");
    expect(events.find(event => event.type === "state.updated")?.state).toEqual({ sessionId: "session_fresh", model: "claude-opus-5" });
  });
});

describe("recovery and Gmail use the resolved profile or refuse", () => {
  it("refuses a protected recovery launch for a pool instance", async () => {
    const resolveCredentialLaunch = vi.fn(ownerCredential);
    const adapter = createClaudeChatProviderAdapter({ homePath: home, spawnFn: fakeClaudeDriver(), resolveCredentialLaunch,
      claudeProfiles: consumer(), resolveNativeProtocol: async () => ({ command: "/qualified/claude", qualified: true }) });
    const sessionId = "8b375f9b-4d46-43ab-8c91-2c7196a2d6b1";
    const at = "2026-12-10T12:00:00.000Z";
    const run = { id: "run_work", chatId: "chat_work", turnId: "cturn_work", attempt: 1, driverKind: "claude_code",
      instanceId: member.instanceId, selection: { instanceId: member.instanceId, model: "claude-opus-5" }, interactionMode: "default",
      permissionMode: "supervised", status: "completed", outcome: "completed", historyBoundarySeq: 0, startedAt: at, completedAt: at,
      createdAt: at, updatedAt: at, capabilitySnapshot: { revision: "rev_a", rootChat: true, attachments: [], resources: [], tools: [],
        approvals: true, userInput: true, resume: true, cancellation: true, worktrees: "optional", interactionModes: ["default"],
        permissionModes: ["supervised"] } } as unknown as CanonicalChatRun;
    expect(await adapter.prepareNativeRecovery({ owner: input().owner, run, state: { sessionId }, sessionId,
      expectedSourceFingerprint: "a".repeat(64), signal: new AbortController().signal })).toBeNull();
    expect(resolveCredentialLaunch).not.toHaveBeenCalled();
  });

  it("offers no Gmail route for the environment a profile launch spawns", async () => {
    const spawnFn = fakeClaudeDriver();
    await collect(createClaudeChatProviderAdapter({ homePath: home, spawnFn, claudeProfiles: consumer() }).start(input()));
    const env = spawnFn.mock.calls[0]![2].env;
    expect(await observeClaudeGmailRoute({ homePath: home, env, modelId: "claude-opus-5", harnessVersion: "2.1.341" })).toBeNull();
  });
});

describe("disabled gate", () => {
  it.each([
    ["the flag is off", { enabled: false }],
    ["no resolver is injected", { resolver: undefined }],
    ["no binding read is injected", { readBinding: undefined }],
  ] as const)("is inert when %s", (_case, overrides) => {
    expect(consumer(overrides as Partial<ClaudeProfileConsumerOptions>)).toBeNull();
    expect(createClaudeProfileConsumer()).toBeNull();
  });

  it("leaves the launch path byte-for-byte unchanged without an enabled resolver", async () => {
    const resolve = vi.spyOn(world.resolver, "resolve");
    const today = fakeClaudeDriver();
    const gated = fakeClaudeDriver();
    const options = { homePath: home, resolveCredentialLaunch: ownerCredential };
    const todayEvents = await collect(createClaudeChatProviderAdapter({ ...options, spawnFn: today }).start(input()));
    const gatedEvents = await collect(createClaudeChatProviderAdapter({ ...options, spawnFn: gated,
      claudeProfiles: consumer({ enabled: false }) }).start(input()));
    expect(gated.mock.calls).toEqual(today.mock.calls);
    expect(gatedEvents).toEqual(todayEvents);
    expect(today.mock.calls[0]![2].env).toMatchObject({ ANTHROPIC_API_KEY: "owner-shared-key" });
    expect(resolve).not.toHaveBeenCalled();
    expect(world.readBinding).not.toHaveBeenCalled();
  });
});
