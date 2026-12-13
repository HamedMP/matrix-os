import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { runBotTurn } from "../../../packages/bot-runtime/src/loop.js";
import { BotBrokerError } from "../../../packages/bot-runtime/src/broker-client.js";
import { createSlackOwnerClient } from "../../../packages/gateway/src/startup/slack-owner-client.js";
import type { Kysely } from "kysely";
import { ROUTED_REVIEW_INSTRUCTION, type BotRunSpec, type BotToolRequest } from "@matrix-os/contracts";
import type { OwnerBotDatabase } from "../../../packages/gateway/src/bots/database.js";
import { admitSessionRun } from "./shared-session-run-support.js";
import { BotBrokerActionError, createBotBrokerActions, type BotRunSource, type BotToolDispatcher } from "../../../packages/gateway/src/bots/broker-actions.js";
import { createBotCheckpointsRepository, type BotCheckpointsRepository } from "../../../packages/gateway/src/bots/repositories/checkpoints.js";
import type { FundedAdmissionQueue } from "../../../packages/gateway/src/funded-ai/admission-queue.js";
import { createBotBindingsRepository } from "../../../packages/gateway/src/bots/repositories/bindings.js";
import { createBotSessionsRepository } from "../../../packages/gateway/src/bots/repositories/sessions.js";
import { createBotTasksRepository } from "../../../packages/gateway/src/bots/repositories/tasks.js";
import { BotRuntimeRegistry, BotRuntimeRegistryError, type BotRuntimeBinding } from "../../../packages/gateway/src/bots/runtime-registry.js";
import { BOT, NOW, OWNER, createBotStateDatabase, insertChat } from "./bot-state-support.js";
import { createRabbitActionGate } from "../../../packages/gateway/src/rabbits/action-gate.js";

const RUNTIME = `runtime_${"e".repeat(32)}`;
const REQUEST_ID = "018f0ce5-7b4a-7f95-a7c8-acae0dc5c5d1";
let db: Kysely<OwnerBotDatabase>;
let destroy: () => Promise<void>;
let binding: BotRuntimeBinding;

const spec: BotRunSpec = {
  route: { api: "anthropic-messages", modelId: "claude-sonnet-5", input: ["text"], contextWindow: 200_000, maxOutputTokens: 4_096 },
  systemPrompt: "You are Research Rabbit.",
  capabilities: ["artifact.write"],
  limits: { maxToolActions: 20 },
  turn: { kind: "prompt", text: "Write the brief." },
};

beforeEach(async () => {
  ({ db, destroy } = await createBotStateDatabase());
  await insertChat(db, "chat_direct1");
  await createBotBindingsRepository(db).bindDirect({ ownerId: OWNER, botId: BOT, chatId: "chat_direct1", now: NOW });
  const task = await createBotTasksRepository(db).create({ ownerId: OWNER, botId: BOT, chatId: "chat_direct1", now: NOW });
  binding = {
    runtimeHandle: RUNTIME, executionGeneration: "6", ownerId: OWNER, botId: BOT, chatId: "chat_direct1",
    taskId: task.taskId, runId: "run_broker1", rootFingerprint: "f".repeat(64), route: spec.route,
    accessSourceId: "matrix_included", capabilities: ["artifact.write", "artifact.read"], requestClass: "interactive",
  };
});
afterEach(async () => { vi.restoreAllMocks(); await destroy(); });

function setup(overrides: {
  maxTrackedRuns?: number;
  tools?: Partial<BotToolDispatcher>;
  fetchImpl?: typeof fetch;
  toolTimeoutMs?: number;
  checkpoints?: (repository: BotCheckpointsRepository, registry: BotRuntimeRegistry) => BotCheckpointsRepository;
  resolveCredentials?: (registry: BotRuntimeRegistry) => unknown;
  fundedAdmission?: FundedAdmissionQueue;
  publish?: () => Promise<void>;
  runs?: Partial<BotRunSource>;
  revalidateBinding?: () => Promise<boolean>;
  authorizeGroup?: import("../../../packages/gateway/src/bots/runtime-registry.js").GroupBotAuthorizer;
  actionGate?: { assert(binding: never, request: BotToolRequest): Promise<void>; isPaused(binding: never): Promise<boolean> };
} = {}) {
  const registry = new BotRuntimeRegistry();
  registry.bind(binding);
  const events = { publish: vi.fn(overrides.publish ?? (async () => undefined)) };
  const tools: BotToolDispatcher = {
    effectClass: () => "write",
    dispatch: vi.fn(async () => ({ result: { ok: true as const, content: [{ type: "text" as const, text: "saved" }] }, outcomeRef: "artifact_1" })),
    ...overrides.tools,
  };
  const lifetime = new AbortController();
  const checkpoints = createBotCheckpointsRepository(db);
  const actions = createBotBrokerActions({
    db,
    registry,
    authorizeGroup: overrides.authorizeGroup,
    sessions: createBotSessionsRepository(db),
    checkpoints: overrides.checkpoints ? overrides.checkpoints(checkpoints, registry) : checkpoints,
    runs: {
      loadRunSpec: vi.fn(async () => spec),
      readImageChunk: vi.fn(async () => ({ mimeType: "image/png" as const, totalChars: 4, data: "AAAA" })),
      ...overrides.runs,
    },
    events,
    tools,
    inference: {
      homePath: "/tmp",
      lifetime: lifetime.signal,
      fundedAdmission: overrides.fundedAdmission,
      revalidateBinding: overrides.revalidateBinding,
      resolveCredentials: (overrides.resolveCredentials
        ? overrides.resolveCredentials(registry)
        : vi.fn(async () => ({ env: { ANTHROPIC_AUTH_TOKEN: "funded-token", ANTHROPIC_BASE_URL: "https://relay.test" } }))) as never,
      fetchImpl: overrides.fetchImpl ?? (vi.fn(async () => new Response("event: done\ndata: {}\n\n", { headers: { "content-type": "text/event-stream" } })) as never),
    },
    now: () => new Date(NOW),
    ...(overrides.toolTimeoutMs ? { toolTimeoutMs: overrides.toolTimeoutMs } : {}),
    ...(overrides.maxTrackedRuns ? { maxTrackedRuns: overrides.maxTrackedRuns } : {}),
    ...(overrides.actionGate ? { actionGate: overrides.actionGate } : {}),
  });
  return { actions, registry, events, tools, lifetime };
}

const frame = (action: Record<string, unknown>) => ({
  version: 1, requestId: REQUEST_ID, runtimeHandle: RUNTIME, executionGeneration: "6", runId: "run_broker1", ...action,
});
const tool = (overrides: Partial<BotToolRequest> = {}) => frame({
  action: "bot.tool",
  tool: { toolCallId: "call_1", capability: "artifact.write", args: { relPath: "briefs/acme.md", content: "# Acme", mimeType: "text/markdown" }, ...overrides },
});

describe("bot broker actions", () => {
  it("fences a background session after asynchronous validation releases its runtime", async () => {
    binding = { ...binding, requestClass: "background" };
    let enter!: () => void, resume!: (value: boolean) => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const validation = new Promise<boolean>(resolve => { resume = resolve; });
    const { actions, registry } = setup({ revalidateBinding: () => { enter(); return validation; } });
    const pending = actions.handleFrame(frame({ action: "bot.session.save", session: { baseRevision: 0, messages: [] } }));
    try { await entered; registry.release(RUNTIME); resume(true);
      await expect(pending).resolves.toMatchObject({ ok: false, code: "stale_generation" });
      expect(await db.selectFrom("bot_agent_sessions").selectAll().execute()).toEqual([]);
    } finally { resume(false); await pending; }
  });
  it("allows final background session settlement after inference cancellation while authority stays valid", async () => {
    binding = { ...binding, requestClass: "background" };
    const { actions, registry } = setup({ revalidateBinding: async () => true });
    registry.cancelInference(binding);
    await expect(actions.handleFrame(frame({ action: "bot.session.save", session: { baseRevision: 0, messages: [] } })))
      .resolves.toMatchObject({ ok: true });
  });
  it.each([
    { action: "bot.session.load" },
    { action: "bot.session.save", session: { baseRevision: 0, messages: [] } },
    { action: "bot.event", event: { seq: 0, event: { type: "assistant_delta", text: "private output" } } },
  ])("revalidates background authority before $action, including final delivery", async request => {
    binding = { ...binding, requestClass: "background" };
    const revalidateBinding = vi.fn(async () => false);
    const { actions, events } = setup({ revalidateBinding });
    await expect(actions.handleFrame(frame(request))).resolves.toMatchObject({ ok: false, code: "not_granted" });
    expect(revalidateBinding).toHaveBeenCalledOnce();
    expect(events.publish).not.toHaveBeenCalled();
    expect(await db.selectFrom("bot_agent_sessions").selectAll().execute()).toEqual([]);
  });
  it("gives only browser actions a bounded human pause deadline", async () => {
    binding.capabilities = ["browser.action"];
    const timeouts = vi.spyOn(AbortSignal, "timeout");
    const { actions } = setup({ toolTimeoutMs: 1, tools: { dispatch: async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
      return { result: { ok: true, content: [{ type: "text", text: "observe again" }] } };
    } } });
    await expect(actions.handleFrame(tool({ capability: "browser.action", args: { action: "snapshot" } })))
      .resolves.toMatchObject({ ok: true });
    expect(timeouts).toHaveBeenCalledWith(360_000);
  });
  it("gives bounded Jev processing time beyond the ordinary tool deadline", async () => {
    binding.capabilities = ["jev.inbox"];
    const timeouts = vi.spyOn(AbortSignal, "timeout");
    const { actions } = setup({ toolTimeoutMs: 1, tools: { dispatch: async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
      return { result: { ok: true, content: [{ type: "text", text: "confirmed" }] } };
    } } });
    await expect(actions.handleFrame(tool({ capability: "jev.inbox", args: { operation: "batch_next", jobId: "jev_batch_" + "a".repeat(32), revision: 1 } })))
      .resolves.toMatchObject({ ok: true });
    expect(timeouts).toHaveBeenCalledWith(600_000);
  });

  it("cancelled Jev processing remains effect unknown and is never replayed", async () => {
    binding.capabilities = ["jev.inbox"];
    const { actions, lifetime, tools } = setup({ tools: { dispatch: vi.fn(async () => {
      lifetime.abort();
      return new Promise(() => undefined);
    }) } });
    const request = tool({ capability: "jev.inbox", args: { operation: "evaluate", receipt: "f".repeat(64) } });
    await expect(actions.handleFrame(request)).resolves.toMatchObject({ ok: false, code: "timeout" });
    const checkpoint = await db.selectFrom("bot_tool_checkpoints").select("phase").where("run_id", "=", binding.runId).executeTakeFirst();
    expect(checkpoint?.phase).toBe("effect_unknown");
    await expect(actions.handleFrame(request)).resolves.toMatchObject({ ok: false });
    expect(tools.dispatch).toHaveBeenCalledTimes(1);
  });

  it("refuses frames for another runtime, generation, or run as stale", async () => {
    const { actions } = setup();
    for (const stale of [
      frame({ action: "bot.session.load", executionGeneration: "5" }),
      frame({ action: "bot.session.load", runId: "run_other" }),
      frame({ action: "bot.session.load", runtimeHandle: `runtime_${"9".repeat(32)}` }),
    ]) {
      await expect(actions.handleFrame(stale)).resolves.toEqual({ version: 1, requestId: REQUEST_ID, ok: false, code: "stale_generation" });
    }
    await expect(actions.handleFrame({ action: "bot.session.load" })).resolves.toBeUndefined();
  });

  it("loads the admitted run and images, and saves the session at its revision", async () => {
    const { actions } = setup();
    await expect(actions.handleFrame(frame({ action: "bot.run.load" }))).resolves.toMatchObject({ ok: true, result: spec });
    await expect(actions.handleFrame(frame({ action: "bot.input.image", image: { index: 0, offset: 0 } })))
      .resolves.toMatchObject({ ok: true, result: { mimeType: "image/png", data: "AAAA" } });
    await expect(actions.handleFrame(frame({ action: "bot.session.load" }))).resolves.toMatchObject({ ok: true, result: { revision: 0, messages: [] } });
    const messages = [{ role: "user", content: "hi", timestamp: 1 }];
    await expect(actions.handleFrame(frame({ action: "bot.session.save", session: { baseRevision: 0, messages } })))
      .resolves.toMatchObject({ ok: true, result: { revision: 1 } });
    await expect(actions.handleFrame(frame({ action: "bot.session.save", session: { baseRevision: 0, messages } })))
      .resolves.toMatchObject({ ok: false, code: "stale_generation" });
  });

  it("registers a batched review only with an exact readonly plan digest", () => {
    const registry = new BotRuntimeRegistry();
    const review = { ...binding, readonlyReviewBatched: true as const, capabilities: [],
      route: { ...binding.route, maxOutputTokens: 2048 } };
    expect(() => registry.bind(review)).toThrow(new BotRuntimeRegistryError("invalid_binding"));
    expect(() => registry.bind({ ...review, readonlySummary: true })).toThrow(new BotRuntimeRegistryError("invalid_binding"));
    expect(() => registry.bind({ ...review, readonlyReviewDigest: "a".repeat(64) })).toThrow(new BotRuntimeRegistryError("invalid_binding"));
    const bound = { ...review, readonlySummary: true as const, readonlyReviewDigest: "a".repeat(64) };
    registry.bind(bound);
    expect(registry.lookupRun(bound)).toEqual(bound);
    registry.shutdown();
  });

  it("loads and saves only the admitted batched review and blocks ordinary transcript events", async () => {
    const originalBinding = binding;
    const reviewResult = { index: 1, text: "File-specific result" };
    const load = frame({ action: "bot.run.load", reviewBatch: 1 });
    const result = frame({ action: "bot.review.result", reviewResult });
    const loadRunSpec = vi.fn<BotRunSource["loadRunSpec"]>();
    const saveReviewResult = vi.fn(async () => true);
    const overrides = { runs: { loadRunSpec, saveReviewResult }, revalidateBinding: async () => true };
    const ordinary = setup(overrides);
    await expect(ordinary.actions.handleFrame(load)).resolves.toMatchObject({ ok: false, code: "denied" });
    await expect(ordinary.actions.handleFrame(result)).resolves.toMatchObject({ ok: false, code: "denied" });
    expect(loadRunSpec).not.toHaveBeenCalled();
    expect(saveReviewResult).not.toHaveBeenCalled();

    binding = { ...originalBinding, route: { ...binding.route, maxOutputTokens: 2048 }, capabilities: [],
      readonlySummary: true, readonlyReviewDigest: "b".repeat(64), readonlyReviewBatched: true };
    const review = setup(overrides);
    const batchSpec: BotRunSpec = {
      ...spec, route: binding.route, capabilities: [], limits: { maxToolActions: 1, maxInferenceCalls: 1 },
      turn: { kind: "prompt", text: ROUTED_REVIEW_INSTRUCTION },
      slackReviewReference: "Second patch batch", slackReviewBatch: { index: 1, count: 2 },
    };
    loadRunSpec.mockResolvedValueOnce({ ...batchSpec, slackReviewBatch: { index: 0, count: 2 } });
    await expect(review.actions.handleFrame(load)).resolves.toMatchObject({ ok: false, code: "denied" });
    loadRunSpec.mockResolvedValueOnce(batchSpec);
    await expect(review.actions.handleFrame(load)).resolves.toMatchObject({ ok: true, result: batchSpec });
    expect(loadRunSpec).toHaveBeenLastCalledWith(binding, 1);
    await expect(review.actions.handleFrame(result)).resolves.toMatchObject({ ok: true, result: { accepted: true } });
    expect(saveReviewResult).toHaveBeenCalledExactlyOnceWith(binding, reviewResult);
    await expect(review.actions.handleFrame(frame({
      action: "bot.event", event: { seq: 0, event: { type: "assistant_delta", text: "Unsaved partial output" } },
    }))).resolves.toMatchObject({ ok: false, code: "denied" });
    await expect(review.actions.handleFrame(frame({ action: "bot.session.load" }))).resolves.toMatchObject({ ok: false, code: "denied" });
    await expect(review.actions.handleFrame(tool())).resolves.toMatchObject({ ok: false, code: "denied" });
    expect(review.events.publish).not.toHaveBeenCalled();
    expect(review.tools.dispatch).not.toHaveBeenCalled();
    review.registry.cancelInference(binding);
    await expect(review.actions.handleFrame(result)).resolves.toMatchObject({ ok: false, code: "stale_generation" });
    expect(saveReviewResult).toHaveBeenCalledOnce();
  });

  it("accepts events only in order, starting at 0 for each run", async () => {
    const { actions, events } = setup();
    const event = (seq: number) => frame({ action: "bot.event", event: { seq, event: { type: "assistant_delta", text: `part ${seq}` } } });
    await expect(actions.handleFrame(event(1))).resolves.toMatchObject({ ok: false, code: "invalid_arguments" });
    await expect(actions.handleFrame(event(0))).resolves.toMatchObject({ ok: true, result: { accepted: true } });
    await expect(actions.handleFrame(event(1))).resolves.toMatchObject({ ok: true });
    await expect(actions.handleFrame(event(1))).resolves.toMatchObject({ ok: false, code: "invalid_arguments" });
    expect(events.publish).toHaveBeenCalledTimes(2);
  });

  it("checkpoints each tool call before and after dispatch and never dispatches a repeat", async () => {
    const { actions, tools } = setup();
    await expect(actions.handleFrame(tool())).resolves.toMatchObject({ ok: true, result: { ok: true, content: [{ text: "saved" }] } });
    const checkpoints = await createBotCheckpointsRepository(db).listForRun({ ownerId: OWNER, runId: "run_broker1" });
    expect(checkpoints).toEqual([expect.objectContaining({ toolCallId: "call_1", phase: "observed_complete", outcomeRef: "artifact_1", effectClass: "write" })]);
    await expect(actions.handleFrame(tool())).resolves.toMatchObject({ ok: false, code: "denied" });
    expect(tools.dispatch).toHaveBeenCalledTimes(1);
    // A capability outside the binding is refused before anything is recorded.
    await expect(actions.handleFrame(tool({ toolCallId: "call_2", capability: "memory.search", args: { query: "x", limit: 3 } } as never)))
      .resolves.toMatchObject({ ok: false, code: "denied" });
    expect(await createBotCheckpointsRepository(db).listForRun({ ownerId: OWNER, runId: "run_broker1" })).toHaveLength(1);
  });

  it("shares the run action budget and checkpoints with nested native task calls", async () => {
    const { actions, tools } = setup(); const signal = new AbortController().signal;
    for (let index = 0; index < 59; index++) await actions.callTool(binding, { toolCallId: `native_${index}`, capability: "artifact.read", args: { relPath: "draft.txt" } }, signal);
    expect(await actions.handleFrame(tool())).toMatchObject({ ok: true });
    await expect(actions.callTool(binding, { toolCallId: "native_exhausted", capability: "artifact.read", args: { relPath: "draft.txt" } }, signal)).rejects.toThrow("budget_exhausted");
    expect(tools.dispatch).toHaveBeenCalledTimes(60);
    const checkpoints = await createBotCheckpointsRepository(db).listForRun({ ownerId: OWNER, runId: "run_broker1" });
    expect(checkpoints).toHaveLength(60); expect(checkpoints.every(checkpoint => checkpoint.phase === "observed_complete")).toBe(true);
  });

  it("keeps a delegated routine mutation alive past the generic dispatch deadline", async () => {
    binding.capabilities = ["routine.control", "artifact.read"];
    const { actions } = setup({ toolTimeoutMs: 5, tools: { dispatch: async () => {
      await new Promise(resolve => setTimeout(resolve, 25));
      return { result: { ok: true, content: [{ type: "text", text: "owner decided" }] } };
    } } });
    const signal = new AbortController().signal;
    const control = {
      capability: "routine.control", toolCallId: "native_pause", routineRequestId: REQUEST_ID,
      args: { operation: "control", routineId: `rt_${"a".repeat(24)}`, baseRevision: 1, status: "paused" },
    } as const satisfies BotToolRequest;

    await expect(actions.callTool(binding, control, signal)).resolves.toMatchObject({ ok: true });
    await expect(actions.handleFrame(tool({ ...control, toolCallId: "canonical_pause" })))
      .resolves.toMatchObject({ ok: false, code: "timeout" });
    await expect(actions.callTool(binding, { capability: "routine.control", toolCallId: "native_list", args: { operation: "list" } }, signal))
      .rejects.toMatchObject({ code: "timeout" });
    await expect(actions.callTool(binding, { capability: "artifact.read", toolCallId: "native_read", args: { relPath: "draft.txt" } }, signal))
      .rejects.toMatchObject({ code: "timeout" });
  });

  it("records refusals as complete, and failures and timeouts as effect unknown", async () => {
    let mode: "refuse" | "throw" | "hang" = "refuse";
    const { actions } = setup({
      toolTimeoutMs: 50,
      tools: {
        dispatch: vi.fn(async (_binding, _request, signal: AbortSignal) => {
          if (mode === "refuse") throw new BotBrokerActionError("not_granted");
          if (mode === "throw") throw new Error("provider exploded at /home/matrix");
          await new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
          return { result: { ok: true as const, content: [{ type: "text" as const, text: "late" }] } };
        }),
      },
    });
    await expect(actions.handleFrame(tool({ toolCallId: "call_refuse" }))).resolves.toMatchObject({ ok: false, code: "not_granted" });
    mode = "throw";
    const thrown = await actions.handleFrame(tool({ toolCallId: "call_throw" }));
    expect(thrown).toMatchObject({ ok: false, code: "unavailable" });
    expect(JSON.stringify(thrown)).not.toContain("/home/matrix");
    mode = "hang";
    await expect(actions.handleFrame(tool({ toolCallId: "call_hang" }))).resolves.toMatchObject({ ok: false, code: "timeout" });
    const phases = Object.fromEntries((await createBotCheckpointsRepository(db).listForRun({ ownerId: OWNER, runId: "run_broker1" }))
      .map((checkpoint) => [checkpoint.toolCallId, checkpoint.phase]));
    expect(phases).toEqual({ call_refuse: "observed_complete", call_throw: "effect_unknown", call_hang: "effect_unknown" });
  });

  it("forwards bot inference with tools on the route's own model and credential", async () => {
    const fetchImpl = vi.fn(async () => new Response("event: message_stop\ndata: {}\n\n", { headers: { "content-type": "text/event-stream" } }));
    const { actions } = setup({ fetchImpl: fetchImpl as never });
    const inference = (body: Record<string, unknown>, overrides: Record<string, unknown> = {}) => ({
      version: 1, action: "inference.messages", requestId: REQUEST_ID, runtimeHandle: RUNTIME, executionGeneration: "6",
      method: "POST", path: "/v1/messages?beta=true", headers: { "anthropic-version": "2023-06-01" }, body: JSON.stringify(body), ...overrides,
    });
    const tools = Array.from({ length: 3 }, (_, index) => ({ name: `tool_${index}`, input_schema: { type: "object" } }));
    await expect(actions.handleFrame(inference({ model: "claude-sonnet-5", stream: true, messages: [], tools })))
      .resolves.toMatchObject({ ok: true, status: 200, headers: { "content-type": "text/event-stream" } });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://relay.test/v1/messages?beta=true");
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe("Bearer funded-token");
    expect(headers.get("x-matrix-funded-claim-key")).toBe(RUNTIME);

    await expect(actions.handleFrame(inference({ model: "claude-opus-5", stream: true, messages: [] }))).resolves.toMatchObject({ ok: false, error: "action_denied" });
    const tooMany = Array.from({ length: 65 }, (_, index) => ({ name: `t${index}` }));
    await expect(actions.handleFrame(inference({ model: "claude-sonnet-5", stream: true, messages: [], tools: tooMany }))).resolves.toMatchObject({ ok: false, error: "invalid_request" });
    await expect(actions.handleFrame(inference({ model: "claude-sonnet-5", stream: true }, {
      action: "inference.chat_completions", path: "/v1/chat/completions", headers: {},
    }))).resolves.toMatchObject({ ok: false, error: "action_denied" });
    await expect(actions.handleFrame(inference({ model: "claude-sonnet-5", stream: true }, { executionGeneration: "5" })))
      .resolves.toMatchObject({ ok: false, error: "action_denied" });
    await expect(actions.handleFrame(inference({ model: "claude-sonnet-5", stream: true }, { path: "/v1/files" }))).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("publishes one event at a time per run, even when frames race", async () => {
    let release: () => void = () => undefined;
    let fail = true;
    const { actions, events } = setup({
      publish: () => new Promise<void>((resolve, reject) => {
        release = () => (fail ? reject(new Error("chat store unavailable")) : resolve());
      }),
    });
    const event = (seq: number) => frame({ action: "bot.event", event: { seq, event: { type: "assistant_delta", text: `part ${seq}` } } });
    const first = actions.handleFrame(event(0));
    const duplicate = actions.handleFrame(event(0));
    const next = actions.handleFrame(event(1));
    await expect(duplicate).resolves.toMatchObject({ ok: false, code: "invalid_arguments" });
    await expect(next).resolves.toMatchObject({ ok: false, code: "invalid_arguments" });
    await vi.waitFor(() => expect(events.publish).toHaveBeenCalledTimes(1));
    release();
    // A failed publish frees the sequence number for the worker's retry.
    await expect(first).resolves.toMatchObject({ ok: false, code: "unavailable" });
    fail = false;
    const retry = actions.handleFrame(event(0));
    await vi.waitFor(() => expect(events.publish).toHaveBeenCalledTimes(2));
    release();
    await expect(retry).resolves.toMatchObject({ ok: true, result: { accepted: true } });
  });

  it("keeps a bound run's event order when released runs fill the tracker", async () => {
    const { actions, registry } = setup({ maxTrackedRuns: 2 });
    const event = (seq: number, runtime = RUNTIME, runId = "run_broker1") => frame({
      action: "bot.event", runtimeHandle: runtime, runId, event: { seq, event: { type: "assistant_delta", text: `part ${seq}` } },
    });
    await expect(actions.handleFrame(event(0))).resolves.toMatchObject({ ok: true });
    for (let index = 0; index < 4; index += 1) {
      const runtime = `runtime_${String(index).repeat(32)}`;
      const runId = `run_other${index}`;
      registry.bind({ ...binding, runtimeHandle: runtime, runId });
      await expect(actions.handleFrame(event(0, runtime, runId))).resolves.toMatchObject({ ok: true });
      registry.release(runtime);
    }
    // The live run's next event still follows its own order.
    await expect(actions.handleFrame(event(1))).resolves.toMatchObject({ ok: true });
    await expect(actions.handleFrame(event(1))).resolves.toMatchObject({ ok: false, code: "invalid_arguments" });
  });

  it("writes the pre-dispatch checkpoint atomically", async () => {
    let failOnce = true;
    const { actions, tools } = setup({
      checkpoints: (repository) => ({
        ...repository,
        markDispatched: async (input, executor) => {
          if (failOnce) {
            failOnce = false;
            throw new Error("connection reset");
          }
          return repository.markDispatched(input, executor);
        },
      }),
    });
    await expect(actions.handleFrame(tool())).resolves.toMatchObject({ ok: false, code: "unavailable" });
    expect(await createBotCheckpointsRepository(db).listForRun({ ownerId: OWNER, runId: "run_broker1" })).toEqual([]);
    expect(tools.dispatch).not.toHaveBeenCalled();
    // Nothing was recorded, so the same tool call may run once the database recovers.
    await expect(actions.handleFrame(tool())).resolves.toMatchObject({ ok: true });
    expect(tools.dispatch).toHaveBeenCalledTimes(1);
  });

  it("never dispatches a tool for a run released while its checkpoint was written", async () => {
    const { actions, tools } = setup({
      checkpoints: (repository, registry) => ({
        ...repository,
        markDispatched: async (input, executor) => {
          registry.release(RUNTIME);
          return repository.markDispatched(input, executor);
        },
      }),
    });
    await expect(actions.handleFrame(tool())).resolves.toMatchObject({ ok: false, code: "stale_generation" });
    expect(tools.dispatch).not.toHaveBeenCalled();
    expect(await createBotCheckpointsRepository(db).listForRun({ ownerId: OWNER, runId: "run_broker1" }))
      .toEqual([expect.objectContaining({ toolCallId: "call_1", phase: "observed_complete", outcomeRef: null })]);
  });

  it("times out a tool whose dispatcher ignores cancellation", async () => {
    const { actions } = setup({
      toolTimeoutMs: 50,
      tools: { dispatch: vi.fn(() => new Promise<never>(() => undefined)) },
    });
    await expect(actions.handleFrame(tool())).resolves.toMatchObject({ ok: false, code: "timeout" });
    expect(await createBotCheckpointsRepository(db).listForRun({ ownerId: OWNER, runId: "run_broker1" }))
      .toEqual([expect.objectContaining({ phase: "effect_unknown" })]);
  });

  describe("inference authorization and failures", () => {
    const inference = (overrides: Record<string, unknown> = {}) => ({
      version: 1, action: "inference.messages", requestId: REQUEST_ID, runtimeHandle: RUNTIME, executionGeneration: "6",
      method: "POST", path: "/v1/messages?beta=true", headers: {},
      body: JSON.stringify({ model: "claude-sonnet-5", stream: true, messages: [] }), ...overrides,
    });
    const streamed = () => new Response("event: message_stop\ndata: {}\n\n", { headers: { "content-type": "text/event-stream" } });

    it("answers provider_unavailable when credentials cannot be resolved", async () => {
      const fetchImpl = vi.fn(async () => streamed());
      const { actions } = setup({
        fetchImpl: fetchImpl as never,
        resolveCredentials: () => vi.fn(async () => { throw new Error("credential issuance failed at /home/matrix"); }),
      });
      const response = await actions.handleFrame(inference());
      expect(response).toEqual({ version: 1, requestId: REQUEST_ID, ok: false, error: "provider_unavailable" });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("never sends for a run released while its credential was resolved", async () => {
      const fetchImpl = vi.fn(async () => streamed());
      const { actions } = setup({
        fetchImpl: fetchImpl as never,
        resolveCredentials: (registry) => vi.fn(async () => {
          registry.release(RUNTIME);
          return { env: { ANTHROPIC_API_KEY: "own-key" } };
        }),
      });
      await expect(actions.handleFrame(inference())).resolves.toMatchObject({ ok: false, error: "action_denied" });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("waits on the funded queue for the run's lifetime and reauthorizes before the first queued send", async () => {
      const fetchImpl = vi.fn(async () => streamed());
      let queued: (() => Promise<unknown>) | undefined;
      let waitSignal: AbortSignal | undefined;
      const fundedAdmission: FundedAdmissionQueue = {
        run: vi.fn(async (input, attempt) => {
          waitSignal = input.signal;
          await new Promise<void>((resolve) => { queued = async () => resolve(); });
          const result = await attempt();
          return (result as { kind: "done"; value: unknown }).value as never;
        }),
        close: vi.fn(),
      };
      const { actions, registry, lifetime } = setup({ fetchImpl: fetchImpl as never, fundedAdmission });
      const pending = actions.handleFrame(inference());
      await vi.waitFor(() => expect(queued).toBeDefined());
      // The queue bounds the wait itself; no 30 second send deadline applies while queued.
      expect(waitSignal?.aborted).toBe(false);
      registry.release(RUNTIME);
      expect(waitSignal?.aborted).toBe(true);
      expect(lifetime.signal.aborted).toBe(false);
      await queued!();
      await expect(pending).resolves.toMatchObject({ ok: false, error: "action_denied" });
      expect(fetchImpl).not.toHaveBeenCalled();
    });
  });
});

it("rechecks canonical managed run authority after a funded queue wait before sending", async () => {
  let allowed = true;
  const fetchImpl = vi.fn();
  const fundedAdmission = { run: async (_input: unknown, work: () => Promise<unknown>) => { allowed = false; const result = await work() as { value: unknown }; return result.value; } } as unknown as FundedAdmissionQueue;
  const { actions } = setup({ fetchImpl: fetchImpl as never, fundedAdmission, revalidateBinding: async () => allowed });
  const response = await actions.handleFrame({ version: 1, requestId: REQUEST_ID, runtimeHandle: RUNTIME, executionGeneration: "6",
    action: "inference.messages", method: "POST", path: "/v1/messages?beta=true", headers: {}, body: JSON.stringify({ model: binding.route.modelId, stream: true }) });
  expect(response).toMatchObject({ ok: false, error: "action_denied" });
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("waits for preflight without recording a dispatched effect and stops noncooperative approval work", async () => {
  const prepare = vi.fn(async () => new Promise<void>(() => {}));
  const { actions, registry, tools } = setup({ tools: { prepare } });
  const work = actions.handleFrame(tool());
  await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce());
  expect(await createBotCheckpointsRepository(db).listForRun({ ownerId: OWNER, runId: "run_broker1" })).toEqual([]);
  registry.cancelInference(binding);
  await expect(work).resolves.toMatchObject({ ok: false, code: "stale_generation" });
  expect(tools.dispatch).not.toHaveBeenCalled();
  expect(await createBotCheckpointsRepository(db).listForRun({ ownerId: OWNER, runId: "run_broker1" })).toEqual([]);
});

describe("group bot broker fencing", () => {
  const group = { sessionGeneration: "1", scopeId: "scope-company", actorId: "user_member", authEpoch: 4, authorityGeneration: 1, authorityRuntimeId: "owner-runtime" };
  const current = () => ({ ...group, ownerId: OWNER, organizationId: "org_company", resourceKind: "chat" as const, resourceId: binding.chatId, capability: "request_ai" as const, membershipScopeId: group.scopeId, role: "owner" as const });
  it("fails closed without a current collaboration authorizer, including context and inference", async () => {
    binding = { ...binding, group };
    const { actions, tools } = setup();
    await expect(actions.handleFrame(frame({ action: "bot.run.load" }))).resolves.toMatchObject({ ok: false, code: "denied" });
    await expect(actions.handleFrame(frame({ action: "bot.session.load" }))).resolves.toMatchObject({ ok: false, code: "denied" });
    await expect(actions.handleFrame(tool())).resolves.toMatchObject({ ok: false, code: "denied" });
    expect(tools.dispatch).not.toHaveBeenCalled();
    await expect(actions.handleFrame({ version: 1, requestId: REQUEST_ID, runtimeHandle: RUNTIME, executionGeneration: "6", action: "inference.messages", method: "POST", path: "/v1/messages?beta=true", headers: { "anthropic-version": "2023-06-01" }, body: JSON.stringify({model: spec.route.modelId, stream: true, messages: []}) }))
      .resolves.toMatchObject({ ok: false, error: "action_denied" });
  });
  it.each([
    ["frame", "deadline"], ["frame", "run"], ["frame", "shutdown"],
    ["tool", "deadline"], ["tool", "run"], ["tool", "shutdown"], ["tool", "child"],
  ] as const)("settles stalled %s authorization on %s without unauthorized effects", async (path, stop) => {
    binding = { ...binding, group, capabilities: ["integration.inventory"] };
    let release!: () => void;
    const authorizeGroup = vi.fn(() => new Promise<ReturnType<typeof current>>((resolve) => { release = () => resolve(current()); }));
    const deadline = new AbortController(), child = new AbortController();
    if (stop === "deadline") vi.spyOn(AbortSignal, "timeout").mockImplementation(() => deadline.signal);
    const { actions, registry, lifetime, events, tools } = setup({ authorizeGroup });
    const work = path === "frame"
      ? actions.handleFrame(frame({ action: "bot.event", event: { seq: 0, event: { type: "assistant_delta", text: "blocked" } } }))
      : actions.callTool(binding, { toolCallId: "auth_wait", capability: "integration.inventory", args: {} }, child.signal)
        .then(() => ({ ok: true }), (error: unknown) => ({ ok: false, code: error instanceof BotBrokerActionError ? error.code : "unexpected" }));
    let outcome: unknown;
    try {
      await vi.waitFor(() => expect(authorizeGroup).toHaveBeenCalledOnce());
      if (stop === "run") { registry.cancelInference(binding); if (path === "frame") release(); }
      else if (stop === "shutdown") lifetime.abort();
      else if (stop === "child") child.abort();
      else deadline.abort();
      outcome = await Promise.race([work, new Promise((resolve) => setTimeout(() => resolve("still pending after cancellation"), 1_000))]);
    } finally { release?.(); await work; }
    if (path === "frame" && stop === "run") {
      expect(outcome).toMatchObject({ ok: true });
      expect(events.publish).toHaveBeenCalledOnce();
      expect(tools.dispatch).not.toHaveBeenCalled();
      return;
    }
    expect(outcome).toMatchObject({ ok: false, code: stop === "run" || stop === "child" ? "stale_generation" : "timeout" });
    if (stop === "deadline") expect(AbortSignal.timeout).toHaveBeenCalledWith(10_000);
    expect(events.publish).not.toHaveBeenCalled(); expect(tools.dispatch).not.toHaveBeenCalled();
    const checkpoints = await createBotCheckpointsRepository(db).listForRun({ ownerId: OWNER, runId: binding.runId });
    expect(checkpoints).toEqual(path === "frame" ? [] : [expect.objectContaining({ phase: "observed_complete", outcomeRef: null })]);
  });
  it("keeps authorized group integration dispatch and its observed checkpoint", async () => {
    binding = { ...binding, group, capabilities: ["integration.inventory"] };
    const { actions, tools } = setup({ authorizeGroup: async () => current() });
    await expect(actions.callTool(binding, { toolCallId: "authorized_inventory", capability: "integration.inventory", args: {} }, new AbortController().signal)).resolves.toMatchObject({ ok: true });
    expect(tools.dispatch).toHaveBeenCalledOnce();
    expect(await createBotCheckpointsRepository(db).listForRun({ ownerId: OWNER, runId: binding.runId })).toEqual([expect.objectContaining({ phase: "observed_complete" })]);
  });
  it("flushes authorized final events and session state after inference cancellation until release", async () => {
    await admitSessionRun(db, OWNER, binding.chatId, binding.runId);
    binding = { ...binding, group, capabilities: ["integration.inventory"] };
    const { actions, registry, events, tools } = setup({ authorizeGroup: async () => current() });
    registry.cancelInference(binding);
    await expect(actions.handleFrame(frame({ action: "bot.event", event: { seq: 0, event: { type: "assistant_delta", text: "Final buffered text" } } })))
      .resolves.toMatchObject({ ok: true });
    await expect(actions.handleFrame(frame({ action: "bot.session.save", session: { baseRevision: 0, messages: [{ role: "user", content: "Question" }] } })))
      .resolves.toMatchObject({ ok: true, result: { revision: 1 } });
    await expect(actions.callTool(binding, { toolCallId: "cancelled_tool", capability: "integration.inventory", args: {} }, new AbortController().signal))
      .rejects.toMatchObject({ code: "stale_generation" });
    expect(events.publish).toHaveBeenCalledOnce(); expect(tools.dispatch).not.toHaveBeenCalled();
    registry.release(RUNTIME);
    await expect(actions.handleFrame(frame({ action: "bot.session.save", session: { baseRevision: 1, messages: [] } })))
      .resolves.toMatchObject({ ok: false, code: "stale_generation" });
  });
  it("still reauthorizes cancelled final delivery and rejects revoked membership", async () => {
    await admitSessionRun(db, OWNER, binding.chatId, binding.runId);
    binding = { ...binding, group };
    const authorizeGroup = vi.fn(async () => current());
    const { actions, registry } = setup({ authorizeGroup });
    registry.cancelInference(binding); authorizeGroup.mockRejectedValueOnce(new Error("membership revoked"));
    await expect(actions.handleFrame(frame({ action: "bot.session.save", session: { baseRevision: 0, messages: [] } })))
      .resolves.toMatchObject({ ok: false, code: "denied" });
    expect(authorizeGroup).toHaveBeenCalledOnce();
  });
  it("rechecks every frame and denies access after revocation", async () => {
    await admitSessionRun(db, OWNER, binding.chatId, binding.runId);
    binding = { ...binding, group, capabilities: [] };
    const authorizeGroup = vi.fn(async () => current());
    const { actions } = setup({ authorizeGroup });
    await expect(actions.handleFrame(frame({ action: "bot.session.load" }))).resolves.toMatchObject({ ok: true });
    authorizeGroup.mockRejectedValueOnce(new Error("membership revoked"));
    await expect(actions.handleFrame(frame({ action: "bot.session.load" }))).resolves.toMatchObject({ ok: false, code: "denied" });
    expect(authorizeGroup).toHaveBeenCalledTimes(2);
  });
  it("refuses personal artifact, memory, and interaction tools even with group authorization", async () => {
    binding = { ...binding, group };
    const { actions, tools } = setup({ authorizeGroup: async () => current() });
    await expect(actions.handleFrame(tool())).resolves.toMatchObject({ ok: false, code: "denied" });
    expect(tools.dispatch).not.toHaveBeenCalled();
  });
  it("isolates shared evidence per canonical run and fences an earlier run's saves", async () => {
    binding = { ...binding, group };
    const { actions, registry } = setup({ authorizeGroup: async () => current() });
    const oldRun = binding.runId;
    const canonicalOld = await admitSessionRun(db, OWNER, binding.chatId, oldRun);
    const messages = [{ role: "user", content: "Brain source A, which will be erased" }];
    await expect(actions.handleFrame(frame({ action: "bot.session.save", session: { baseRevision: 0, messages } })))
      .resolves.toMatchObject({ ok: true, result: { revision: 1 } });
    await expect(actions.handleFrame(frame({ action: "bot.session.load" })))
      .resolves.toMatchObject({ ok: true, result: { revision: 1, messages } });
    registry.release(RUNTIME);
    binding = { ...binding, runId: "run_broker2" };
    await canonicalOld.complete(); await admitSessionRun(db, OWNER, binding.chatId, binding.runId);
    registry.bind(binding);
    // The same group, immutable policy session generation and root must not
    // resume an earlier request's evidence after it has been deleted/revised.
    await expect(actions.handleFrame(frame({ action: "bot.session.load", runId: binding.runId })))
      .resolves.toMatchObject({ ok: true, result: { revision: 2, messages: [] } });
    await expect(actions.handleFrame(frame({ action: "bot.session.save", runId: oldRun, session: { baseRevision: 2, messages } })))
      .resolves.toMatchObject({ ok: false, code: "stale_generation" });
    const nextMessages = [{ role: "user", content: "Current request's fresh evidence only" }];
    await expect(actions.handleFrame(frame({ action: "bot.session.save", runId: binding.runId, session: { baseRevision: 2, messages: nextMessages } })))
      .resolves.toMatchObject({ ok: true, result: { revision: 3 } });
    await expect(actions.handleFrame(frame({ action: "bot.session.load", runId: binding.runId })))
      .resolves.toMatchObject({ ok: true, result: { messages: nextMessages } });
  });
});

describe("rabbit action gate seam (FR-16)", () => {
  const gateFor = (rule: "allow" | "ask" | "deny" | Error, profiled = true) => createRabbitActionGate({
    decide: vi.fn(async () => { if (rule instanceof Error) throw rule; return { rule, profiled }; }),
  }, { enabled: async () => true });

  it("refuses a denied action before preflight, checkpoint or dispatch", async () => {
    const prepare = vi.fn(async () => undefined);
    const { actions, tools } = setup({ actionGate: gateFor("deny"), tools: { prepare } });
    await expect(actions.handleFrame(tool())).resolves.toMatchObject({ ok: false, code: "denied" });
    expect(prepare).not.toHaveBeenCalled();
    expect(tools.dispatch).not.toHaveBeenCalled();
    expect(await db.selectFrom("bot_tool_checkpoints").selectAll().execute()).toEqual([]);
  });

  it("refuses when the rabbit policy cannot be read, rather than allowing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { actions, tools } = setup({ actionGate: gateFor(Object.assign(new Error("connection lost"), { code: "57P01" })) });
    await expect(actions.handleFrame(tool())).resolves.toMatchObject({ ok: false, code: "unavailable" });
    expect(tools.dispatch).not.toHaveBeenCalled();
    expect(await db.selectFrom("bot_tool_checkpoints").selectAll().execute()).toEqual([]);
  });

  it("refuses every tool call of a paused rabbit", async () => {
    const gate = createRabbitActionGate({ decide: vi.fn(async () => ({ rule: "allow" as const, profiled: true })) }, { enabled: async () => true, paused: async () => true });
    const { actions, tools } = setup({ actionGate: gate });
    await expect(actions.handleFrame(tool())).resolves.toMatchObject({ ok: false, code: "not_granted" });
    expect(tools.dispatch).not.toHaveBeenCalled();
    expect(await db.selectFrom("bot_tool_checkpoints").selectAll().execute()).toEqual([]);
  });

  it("refuses a rabbit's ask on a file write before preflight, checkpoint or dispatch, since nothing would ask the owner", async () => {
    const prepare = vi.fn(async () => undefined);
    const { actions, tools } = setup({ actionGate: gateFor("ask"), tools: { prepare } });
    await expect(actions.handleFrame(tool())).resolves.toMatchObject({ ok: false, code: "not_granted" });
    expect(prepare).not.toHaveBeenCalled();
    expect(tools.dispatch).not.toHaveBeenCalled();
    expect(await db.selectFrom("bot_tool_checkpoints").selectAll().execute()).toEqual([]);
  });

  it("leaves an ask to a capability that asks the owner itself, and an allow to run", async () => {
    binding.capabilities = ["github.developer", "artifact.write"];
    const prepare = vi.fn(async () => undefined);
    const { actions, tools } = setup({ actionGate: gateFor("ask"), tools: { prepare } });
    await expect(actions.handleFrame(tool({ capability: "github.developer", args: { action: "push", path: "repo", expectedHead: "a".repeat(40) } })))
      .resolves.toMatchObject({ ok: true });
    expect(prepare).toHaveBeenCalledOnce();
    expect(tools.dispatch).toHaveBeenCalledOnce();
    const allowed = setup({ actionGate: gateFor("allow") });
    await expect(allowed.actions.handleFrame(tool({ toolCallId: "call_2" }))).resolves.toMatchObject({ ok: true });
    expect(allowed.tools.dispatch).toHaveBeenCalledOnce();
  });

  it("does not refuse a file write of a bot that has no rabbit profile", async () => {
    const { actions, tools } = setup({ actionGate: gateFor("ask", false) });
    await expect(actions.handleFrame(tool())).resolves.toMatchObject({ ok: true });
    expect(tools.dispatch).toHaveBeenCalledOnce();
  });

  describe("at the effect boundary, after the owner's approval", () => {
    const push = () => tool({ capability: "github.developer", args: { action: "push", path: "repo", expectedHead: "a".repeat(40) } });
    /** A preflight that waits on the owner; `approve` lets it finish. */
    function pendingApproval() {
      let settle: () => void = () => undefined;
      const prepare = vi.fn(() => new Promise<void>(resolve => { settle = resolve; }));
      return { prepare, approve: () => settle() };
    }
    /** Refused before any effect: the call is settled, never left as an effect the owner must check. */
    const expectSettledWithoutEffect = async (dispatch: unknown) => {
      expect(dispatch).not.toHaveBeenCalled();
      expect(await createBotCheckpointsRepository(db).listForRun({ ownerId: OWNER, runId: "run_broker1" }))
        .toEqual([expect.objectContaining({ toolCallId: "call_1", phase: "observed_complete", outcomeRef: null })]);
    };

    it("never dispatches an approved action whose rule became deny while its approval was pending", async () => {
      binding.capabilities = ["github.developer"];
      let rule: "ask" | "deny" = "ask";
      const gate = createRabbitActionGate({ decide: vi.fn(async () => ({ rule, profiled: true })) }, { enabled: async () => true });
      const { prepare, approve } = pendingApproval();
      const { actions, tools } = setup({ actionGate: gate, tools: { prepare } });
      const work = actions.handleFrame(push());
      await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce());
      rule = "deny";
      approve();
      await expect(work).resolves.toMatchObject({ ok: false, code: "denied" });
      await expectSettledWithoutEffect(tools.dispatch);
    });

    it("never dispatches an approved action of a rabbit paused while its approval was pending", async () => {
      binding.capabilities = ["github.developer"];
      let paused = false;
      const gate = createRabbitActionGate({ decide: vi.fn(async () => ({ rule: "ask" as const, profiled: true })) },
        { enabled: async () => true, paused: async () => paused });
      const { prepare, approve } = pendingApproval();
      const { actions, tools } = setup({ actionGate: gate, tools: { prepare } });
      const work = actions.handleFrame(push());
      await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce());
      paused = true;
      approve();
      await expect(work).resolves.toMatchObject({ ok: false, code: "not_granted" });
      await expectSettledWithoutEffect(tools.dispatch);
    });

    it("refuses, with nothing dispatched, when the rule cannot be read again", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const assert = vi.fn<(binding: never, request: BotToolRequest) => Promise<void>>()
        .mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("connection lost at /home/matrix"));
      const { actions, tools } = setup({ actionGate: { assert, isPaused: async () => false } });
      const refused = await actions.handleFrame(tool());
      expect(refused).toMatchObject({ ok: false, code: "unavailable" });
      expect(JSON.stringify(refused)).not.toContain("/home/matrix");
      expect(assert).toHaveBeenCalledTimes(2);
      await expectSettledWithoutEffect(tools.dispatch);
    });

    it("stops waiting on a rule read that outlasts the tool deadline, with nothing dispatched", async () => {
      const assert = vi.fn<(binding: never, request: BotToolRequest) => Promise<void>>()
        .mockResolvedValueOnce(undefined).mockImplementationOnce(() => new Promise<void>(() => undefined));
      const { actions, tools } = setup({ toolTimeoutMs: 50, actionGate: { assert, isPaused: async () => false } });
      await expect(actions.handleFrame(tool())).resolves.toMatchObject({ ok: false, code: "timeout" });
      await expectSettledWithoutEffect(tools.dispatch);
    });
  });
});
it("keeps summary sessions ephemeral without replacing the ordinary bot session",async()=>{
 binding={...binding,readonlySummary:true,capabilities:[],route:{...binding.route,maxOutputTokens:2048}};
 const {actions}=setup({revalidateBinding:async()=>true});
 const stored=createBotSessionsRepository(db);
 await stored.save({ownerId:OWNER,botId:BOT,chatId:binding.chatId,baseRevision:0,messages:[],tokenEstimate:0,runtimeVersions:{},now:NOW});
 const before=await stored.load({ownerId:OWNER,botId:BOT,chatId:binding.chatId});
 expect(await actions.handleFrame(frame({action:"bot.session.load"}))).toMatchObject({ok:true,result:{revision:0,messages:[],needsRecompaction:false}});
 expect(await actions.handleFrame(frame({action:"bot.session.save",session:{baseRevision:0,messages:[]}}))).toMatchObject({ok:true,result:{revision:1}});
 expect(await stored.load({ownerId:OWNER,botId:BOT,chatId:binding.chatId})).toEqual(before);
 expect(await actions.handleFrame(tool())).toMatchObject({ok:false,code:"denied"});
});

it.each([
  { words: 1, release: "allowed" },
  { words: 60, release: "allowed" },
  { words: 60, release: "revoked" },
  { words: 60, release: "unavailable" },
])("checks Slack once when publishing the private review ($words words, $release)", async ({ words, release }) => {
  binding = { ...binding, capabilities: [], readonlySummary: true, readonlyReviewDigest: "b".repeat(64),
    route: { ...binding.route, maxOutputTokens: 2048 } };
  let atDelivery = false;
  const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
    expect(new URL(String(url)).pathname).toBe("/internal/slack/thread-context/access");
    if (atDelivery && release === "unavailable") return Response.json({ error: "Unavailable" }, { status: 503 });
    return Response.json({ allowed: !atDelivery || release === "allowed" });
  });
  const slack = createSlackOwnerClient({ platformUrl: "https://slack.test", handle: "owner-dev", token: "a".repeat(64), fetchImpl });
  const { actions, events } = setup({ revalidateBinding: async () => (await slack.readThreadContextAccess({
    ownerId: OWNER, botId: BOT, chatId: binding.chatId, runtimeId: RUNTIME, grantId: "c".repeat(64),
  }, new AbortController().signal)).allowed });
  const text = "src/index.ts changes the default. " + "evidence ".repeat(words);
  const provider = fauxProvider({ models: [{ id: binding.route.modelId }], tokenSize: { min: 8, max: 8 } });
  provider.setResponses([fauxAssistantMessage(text)]);
  const approvedText: string[] = [];
  // Model each token arriving after the ordinary live preview flush interval.
  let time = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => time);
  const result = await runBotTurn({
    command: { ...spec, route: binding.route, capabilities: [], limits: { maxToolActions: 1, maxInferenceCalls: 1 },
      kind: "bot.run", version: 1, runId: binding.runId, slackReviewReference: "src/index.ts\n+const value = 1;",
      turn: { kind: "prompt", text: ROUTED_REVIEW_INSTRUCTION } },
    route: { provider: provider.provider, model: provider.getModel() }, bridgeOrigin: "http://127.0.0.1:41000",
    onAgent: agent => { agent.subscribe(event => {
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") time += 300;
      if (event.type === "message_end" && event.message.role === "assistant") atDelivery = true;
    }); },
    broker: {
      loadSession: async () => ({ revision: 0, messages: [], needsRecompaction: false }),
      saveSession: async () => ({ revision: 1 }), tool: async () => { throw new Error("Unexpected tool"); },
      event: async event => {
        const reply = await actions.handleFrame(frame({ action: "bot.event", event }));
        if (!reply?.ok) throw new BotBrokerError("not_granted");
        if (event.event.type === "assistant_delta") approvedText.push(event.event.text);
      },
    },
  });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(events.publish).toHaveBeenCalledTimes(release === "allowed" ? 1 : 0);
  expect(result.status).toBe(release === "allowed" ? "completed" : "failed");
  expect(approvedText.join("")).toBe(release === "allowed" ? text : "");
});
