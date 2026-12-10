import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HarnessLimitSignalSchema } from "@matrix-os/contracts/ai-accounts";
import { createClaudeSteerStreamHarness } from "../helpers/claude-steer-stream-harness";
import { accountSettings, createChatSwitchWorld, switchCatalog } from "../fixtures/chat-account-switch";
import { createChatAccountLimitProducer } from "../../packages/gateway/src/chat/account-limit-signal";
import { chatLimitEventId, readChatSwitchSourceRun, uuidV5 } from "../../packages/gateway/src/chat/account-switch-run";
import { createCodingAgentThreadStore } from "../../packages/gateway/src/coding-agents/thread-store";
import { createCanonicalCodingChatProviderAdapter } from "../../packages/gateway/src/chat/coding-provider-adapter";
import { completionEvents } from "../../packages/gateway/src/coding-agents/codex-terminal-events";
import { codexTerminalFailureReason } from "../../packages/gateway/src/coding-agents/codex-terminal-failure.mjs";

// 5.5 mid-task switch, step 2 (ENG-771). User outcome: when a Chat run stops because the
// owner's account hit its usage limit, the account pool hears about it exactly once, with
// the window and reset the harness actually reported, so a saved switch/handoff can run.
// Faults caught: no report; a report mid-turn or for an ordinary failure; a guessed reset
// time; a duplicate report; an executor offered for an unverified account.
// Recorded shapes: Claude Code stream-json `rate_limit_event` (Agent SDK SDKRateLimitEvent),
// the `assistant` rate_limit API-error envelope and the weekly-limit `result`; the Codex
// app-server `error` notification with `codexErrorInfo: "usageLimitExceeded"`.
// OpenCode and Pi: their runners report every failure as `provider_run_failed` and the
// native errors do not distinguish an account allowance from a transient 429, so no
// limit shape is knowable there; they emit nothing (documented in coding-provider-adapter).

function claudeUtcResetText(at: Date): string {
  const month = at.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  const hour = at.getUTCHours() % 12 || 12;
  return `You've hit your weekly limit · resets ${month} ${at.getUTCDate()}, ${hour}${at.getUTCHours() < 12 ? "am" : "pm"} (UTC)`;
}

const inTwoDays = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 + 48 * 3_600_000);
const rejected = (rateLimitType: string, resetsAt: Date) => ({
  type: "rate_limit_event", uuid: "0f6b1c1e-7c7a-4f43-9d1c-2b6f0e1a9c55", session_id: "claude_stream_session",
  rate_limit_info: { status: "rejected", resetsAt: Math.floor(resetsAt.getTime() / 1000), rateLimitType,
    overageStatus: "rejected", overageDisabledReason: "org_level_disabled", isUsingOverage: false },
});
const tooManyRequests = { type: "assistant", error: "rate_limit", isApiErrorMessage: true, session_id: "claude_stream_session",
  message: { role: "assistant", content: [{ type: "text", text: "Too many requests. Try again later." }] } };
const weeklyResult = (text: string) => ({ type: "result", subtype: "error", is_error: true, result: text, session_id: "claude_stream_session" });

describe("Claude limit stops (real Claude adapter, recorded stream-json)", () => {
  let harness: Awaited<ReturnType<typeof createClaudeSteerStreamHarness>> | undefined;
  afterEach(async () => { await harness?.close(); harness = undefined; });

  it.each([
    ["the weekly result with a rejected seven_day event", [rejected("seven_day", inTwoDays), weeklyResult(claudeUtcResetText(inTwoDays))],
      { window: "week", resetsAt: inTwoDays.toISOString() }],
    ["a rate_limit envelope with a rejected five_hour event", [rejected("five_hour", new Date(inTwoDays.getTime() - 44 * 3_600_000)), tooManyRequests],
      { window: "5h", resetsAt: new Date(inTwoDays.getTime() - 44 * 3_600_000).toISOString() }],
    ["the weekly result alone, in UTC", [weeklyResult(claudeUtcResetText(inTwoDays))], { window: "week", resetsAt: inTwoDays.toISOString() }],
    ["the weekly result alone, in a local zone", [weeklyResult("You've hit your weekly limit · resets Dec 15, 2am (Europe/Berlin)")],
      { window: "week", resetsAt: null }],
  ] as const)("reports %s once, after the run has failed", async (_case, lines, expected) => {
    const port = { onLimitSignal: vi.fn(async () => ({}) as never), findPoolMember: vi.fn(async () => null) };
    let producer: ReturnType<typeof createChatAccountLimitProducer> | undefined;
    harness = await createClaudeSteerStreamHarness({ orchestrator: { accountLimits: {
      runStopped: (stop) => producer!.runStopped(stop),
    } } });
    producer = createChatAccountLimitProducer({ port: () => port,
      readRun: (owner, chatId, runId) => readChatSwitchSourceRun(harness!.repository.kysely, owner, chatId, runId) });
    const admitted = await harness.admit();
    await vi.waitFor(() => expect(harness!.children).toHaveLength(1));
    for (const line of lines) harness.children[0]!.line(line);
    expect(port.onLimitSignal).not.toHaveBeenCalled();
    harness.children[0]!.exit(1);
    await harness.orchestrator.drain();
    await producer.settled();

    expect((await harness.getDetail()).runs.at(-1)?.status).toBe("failed");
    expect(port.onLimitSignal).toHaveBeenCalledTimes(1);
    const [signal, execute] = port.onLimitSignal.mock.calls[0] as unknown as [unknown, unknown];
    expect(HarnessLimitSignalSchema.parse(signal)).toMatchObject({
      sessionRef: `chat:${harness.chatId}/${admitted.run.id}`, harness: "claude", memberId: null,
      limitEventId: chatLimitEventId(admitted.run.id, expected.window), model: "sonnet", ...expected,
    });
    // The harness's instance proves no account: the pause is recorded, nothing may act on it.
    expect(port.findPoolMember).not.toHaveBeenCalled();
    expect(execute).toBeUndefined();
  }, 20_000);

  it.each([
    ["an ordinary failure", [weeklyResult("The tool crashed while reading the file.")]],
    ["temporary throttling with no rejected account", [tooManyRequests]],
    ["a rejected account event whose run failed for another reason", [rejected("seven_day", inTwoDays), weeklyResult("The tool crashed.")]],
  ] as const)("reports nothing for %s", async (_case, lines) => {
    const port = { onLimitSignal: vi.fn(async () => ({}) as never), findPoolMember: vi.fn(async () => null) };
    let producer: ReturnType<typeof createChatAccountLimitProducer> | undefined;
    harness = await createClaudeSteerStreamHarness({ orchestrator: { accountLimits: { runStopped: (stop) => producer!.runStopped(stop) } } });
    producer = createChatAccountLimitProducer({ port: () => port,
      readRun: (owner, chatId, runId) => readChatSwitchSourceRun(harness!.repository.kysely, owner, chatId, runId) });
    await harness.admit();
    await vi.waitFor(() => expect(harness!.children).toHaveLength(1));
    for (const line of lines) harness.children[0]!.line(line);
    harness.children[0]!.exit(1);
    await harness.orchestrator.drain();
    await producer.settled();
    expect((await harness.getDetail()).runs.at(-1)?.status).toBe("failed");
    expect(port.onLimitSignal).not.toHaveBeenCalled();
  }, 20_000);
});

// The Codex app-server error as recorded: the typed info is the evidence, the text is never kept.
const CODEX_USAGE_LIMIT_ERROR = {
  message: "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 3:42 PM.",
  codexErrorInfo: "usageLimitExceeded", additionalDetails: null,
};

describe("Codex limit stops (real coding adapter and thread store)", () => {
  let world: Awaited<ReturnType<typeof createChatSwitchWorld>> | undefined;
  let homePath: string | undefined;
  afterEach(async () => {
    await world?.close(); world = undefined;
    if (homePath) await rm(homePath, { recursive: true, force: true });
  });

  async function codexWorld(error: unknown, port: Parameters<typeof createChatSwitchWorld>[0]["port"], executor?: () => unknown) {
    homePath = await mkdtemp(join(tmpdir(), "chat-codex-limit-"));
    const threads = createCodingAgentThreadStore({ homePath, providers: [{
      providerId: "codex",
      async startThread({ thread, nextEventId, now }) {
        return { events: completionEvents({ threadId: thread.id, outcome: "failed", occurredAt: now().toISOString(), nextEventId,
          ...(codexTerminalFailureReason(error) ? { failureReason: codexTerminalFailureReason(error) } : {}) }) };
      },
    }] });
    world = await createChatSwitchWorld({
      settings: accountSettings({ codex: "owner_openai_key" }), catalog: switchCatalog([{ id: "codex_default", driverKind: "codex" }]),
      drivers: [], realAdapters: [createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads })], port,
      ...(executor ? { executorFor: () => () => executor as never } : {}),
    });
    await world.repository.create(world.owner, { id: "chat_codex_limit", clientRequestId: "req_codex_limit", title: "Codex" });
    const admitted = await world.orchestrator.admitTurn(world.principal, world.owner, "chat_codex_limit", {
      clientRequestId: "req_codex_limit_turn", baseRevision: 0, parts: [{ type: "text", text: "Port the parser." }],
      selection: { instanceId: "codex_default", model: "gpt-5.6-sol" }, interactionMode: "default", permissionMode: "supervised",
    });
    await world.settle();
    return admitted;
  }

  it("reports the usage limit with the run's proven account member and an executor", async () => {
    const memberId = "8d1f0c6a-1b2c-4d3e-9f40-5a6b7c8d9e0f";
    const port = { onLimitSignal: vi.fn(async () => ({}) as never), findPoolMember: vi.fn(async () => memberId) };
    const executor = Object.assign(async () => true, { reconcile: async () => false });
    const admitted = await codexWorld(CODEX_USAGE_LIMIT_ERROR, () => port, executor);
    expect((await world!.runRow(admitted.run.id)).status).toBe("failed");
    expect(port.findPoolMember).toHaveBeenCalledWith("codex", "owner_openai");
    expect(port.onLimitSignal).toHaveBeenCalledTimes(1);
    const [signal, execute] = port.onLimitSignal.mock.calls[0] as unknown as [unknown, unknown];
    expect(signal).toMatchObject({ sessionRef: `chat:chat_codex_limit/${admitted.run.id}`, harness: "codex", memberId,
      window: "unknown", resetsAt: null, model: "gpt-5.6-sol", limitEventId: chatLimitEventId(admitted.run.id, "unknown") });
    expect(execute).toBe(executor);
  }, 20_000);

  it.each([
    ["a transient 429", { codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 429 } } }],
    ["an authentication failure", { codexErrorInfo: "unauthorized" }],
  ])("reports nothing for %s", async (_case, error) => {
    const port = { onLimitSignal: vi.fn(async () => ({}) as never), findPoolMember: vi.fn(async () => null) };
    const admitted = await codexWorld(error, () => port);
    expect((await world!.runRow(admitted.run.id)).status).toBe("failed");
    expect(port.onLimitSignal).not.toHaveBeenCalled();
  }, 20_000);

  it("keeps the run's failure when the account switcher is not available", async () => {
    const admitted = await codexWorld(CODEX_USAGE_LIMIT_ERROR, () => null);
    expect((await world!.runRow(admitted.run.id)).status).toBe("failed");
  }, 20_000);
});

describe("limit event identity", () => {
  it("is a standard name-based UUID, stable for retries of one run's failure", () => {
    // RFC 9562 appendix A.4 test vector (DNS namespace, "www.example.com").
    expect(uuidV5("www.example.com", "6ba7b810-9dad-11d1-80b4-00c04fd430c8")).toBe("2ed6657d-e927-568b-95e1-2665a8aea6a2");
    expect(chatLimitEventId("run_a", "week")).toBe(chatLimitEventId("run_a", "week"));
    expect(new Set([chatLimitEventId("run_a", "week"), chatLimitEventId("run_a", "5h"), chatLimitEventId("run_b", "week")]).size).toBe(3);
  });
});
