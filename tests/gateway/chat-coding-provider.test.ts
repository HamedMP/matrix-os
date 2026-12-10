import { openToolOutput, sealToolOutput } from "../../packages/gateway/src/coding-agents/protected-tool-output.mjs";
import {
  AgentThreadEventSchema,
  AgentThreadSnapshotSchema,
  type AgentThreadEvent,
  type AgentThreadSnapshot,
} from "@matrix-os/contracts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createCanonicalCodingChatProviderAdapter } from "../../packages/gateway/src/chat/coding-provider-adapter.js";
import {
  createCodingAgentThreadStore,
  type CodingAgentThreadStore,
  type CodingAgentTurnStore,
} from "../../packages/gateway/src/coding-agents/thread-store.js";
import type { CanonicalProviderRunEvent } from "../../packages/gateway/src/chat/provider-adapter.js";
import { assistantMessageId, openAssistantCredential } from "../../packages/gateway/src/chat/assistant-credential-crypto.js";

const owner = { type: "personal" as const, ownerId: "owner_coding" };
const occurredAt = "2026-08-26T00:00:00.000Z";

function input(overrides: Record<string, unknown> = {}) {
  return {
    owner,
    chatId: "chat_coding",
    turnId: "cturn_coding",
    runId: "run_coding",
    prompt: "ship it",
    parts: [{ type: "text" as const, text: "ship it" }],
    selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
    interactionMode: "default",
    permissionMode: "supervised",
    projectSlug: "matrix-os",
    worktreeId: "wt_feature",
    signal: new AbortController().signal,
    ...overrides,
  };
}

function event(value: Omit<AgentThreadEvent, "eventId" | "threadId" | "occurredAt"> & {
  eventId: string;
  threadId?: string;
}): AgentThreadEvent {
  return AgentThreadEventSchema.parse({
    ...value,
    threadId: value.threadId ?? "thread_native",
    occurredAt,
  });
}

function snapshot(events: AgentThreadEvent[]): AgentThreadSnapshot {
  return AgentThreadSnapshotSchema.parse({
    thread: {
      id: "thread_native",
      providerId: "codex",
      title: "Canonical Chat",
      status: events.some((candidate) => candidate.type === "thread.completed") ? "completed" : "running",
      attention: "none",
      projectId: "matrix-os",
      createdAt: occurredAt,
      updatedAt: occurredAt,
    },
    events: { items: events, hasMore: false, limit: 200 },
  });
}

type Sink = Parameters<CodingAgentThreadStore["registerEventSink"]>[0];

function fakeStore(initialEvents: AgentThreadEvent[]) {
  let sink: Sink | undefined;
  const createThread = vi.fn(async (_principal, request) => {
    expect(request).toMatchObject({
      providerId: "codex",
      projectId: "matrix-os",
      worktreeId: "wt_feature",
      model: "gpt-5.6-sol",
      modelOptions: [{ id: "service_tier", value: "default" }],
      mode: "default",
      approvalPolicy: "on_request",
      sandboxMode: "workspace_write",
    });
    return { snapshot: snapshot(initialEvents), existing: false };
  });
  const acceptTurn = vi.fn(async () => ({
    threadId: "thread_native",
    turnId: "turn_native",
    status: "accepted" as const,
    acceptedAt: occurredAt,
  }));
  const getThread = vi.fn(async () => snapshot(initialEvents));
  const abortThread = vi.fn(async () => snapshot([]));
  const steerTurn = vi.fn(async () => undefined);
  const submitApproval = vi.fn(async () => snapshot([]));
  const registerEventSink = vi.fn((candidate: Sink) => {
    sink = candidate;
    return { dispose: vi.fn() };
  });
  const store = {
    createThread,
    acceptTurn,
    getThread,
    abortThread,
    steerTurn,
    submitApproval,
    registerEventSink,
  } as unknown as CodingAgentThreadStore & CodingAgentTurnStore;
  return {
    store,
    createThread,
    acceptTurn,
    getThread,
    abortThread,
    steerTurn,
    submitApproval,
    publish(events: AgentThreadEvent[], tokenUsage?: {
      inputTokens: number;
      outputTokens: number;
      cachedInputTokens?: number;
      reasoningOutputTokens?: number;
    }) {
      sink?.({ ownerId: owner.ownerId, threadId: "thread_native", events, tokenUsage });
    },
  };
}

describe("canonical coding Chat Provider adapter", () => {
  it("records a content-free runner link for the first and accepted follow-up turns", async () => {
    vi.stubEnv("MATRIX_CODEX_SEND_TIMINGS", "1");
    const logged: Array<Record<string, unknown>> = [];
    const info = vi.spyOn(console, "info").mockImplementation((prefix, payload) => {
      if (prefix === "[chat-send-timing]") logged.push(JSON.parse(String(payload)) as Record<string, unknown>);
    });
    try {
      const first = fakeStore([event({ type: "thread.completed", eventId: "evt_first_complete", outcome: "completed" })]);
      const firstAdapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: first.store });
      for await (const _item of firstAdapter.start(input())) { /* drain */ }
      const followup = fakeStore([
        event({ type: "turn.accepted", eventId: "evt_accepted", turnId: "turn_native",
          clientRequestId: "req_followup", acceptedAt: occurredAt }),
        event({ type: "thread.completed", eventId: "evt_complete", outcome: "completed" }),
      ]);
      const followupAdapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: followup.store });
      for await (const _item of followupAdapter.resume!({ ...input({ runId: "run_followup" }),
        resumeState: { conversationId: "thread_native" } })) { /* drain */ }
      expect(logged.map(({ runId, stage }) => [runId, stage])).toEqual([
        ["run_coding", "runner_link"], ["run_followup", "runner_link"],
      ]);
      expect(logged[0]).toMatchObject({ turnIndex: 1, session: logged[1]?.session });
      expect(logged[1]?.turnKey).toMatch(/^[a-f0-9]{20}$/);
      expect(JSON.stringify(logged)).not.toMatch(/thread_native|turn_native|req_coding/);
    } finally {
      info.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it.each([false, true])("projects split Codex paths and credentials for shared=%s", async (shared) => {
    const fake = fakeStore([
      event({ type: "assistant.text.delta", eventId: "evt_path_1", messageId: "msg_final", delta: "Open /home/ma" }),
      event({ type: "assistant.text.delta", eventId: "evt_path_2", messageId: "msg_final", delta: "trix/home/apps/chart.png. ACCESS_TO" }),
      event({ type: "assistant.text.delta", eventId: "evt_secret", messageId: "msg_final", delta: "KEN=qa-fake-2058" }),
      event({ type: "thread.completed", eventId: "evt_done", outcome: "completed" }),
    ]);
    const credentialKey = Buffer.alloc(32, 11);
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store, toolOutputKey: credentialKey });
    const received: CanonicalProviderRunEvent[] = [];
    for await (const item of adapter.start(input(shared ? { sharedScopeId: "scope_qa" } : {}))) received.push(item);
    const answer = received.filter((item) => item.type === "assistant.delta").map((item) => item.delta).join("");
    expect(answer).toBe(shared
      ? "Open ~/apps/chart.png. [redacted credential]"
      : "Open /home/matrix/home/apps/chart.png. [redacted credential]");
    expect(JSON.stringify(received)).not.toContain("qa-fake-2058");
    const sealedEvent = received.find((item) => item.type === "assistant.delta" && item.credentials?.length);
    if (shared) expect(sealedEvent).toBeUndefined();
    else {
      expect(sealedEvent?.type).toBe("assistant.delta");
      if (sealedEvent?.type === "assistant.delta") {
        const sealed = sealedEvent.credentials![0]!;
        expect(openAssistantCredential(credentialKey, {
          ownerId: owner.ownerId, chatId: "chat_coding", runId: "run_coding",
          messageId: assistantMessageId("run_coding", sealedEvent.messageId), occurrenceId: sealed.occurrenceId,
        }, sealed.envelope)).toBe("qa-fake-2058");
      }
    }
  });

  it("enriches the same canonical command on completion in live and recovered snapshots", async () => {
    const initial = [event({ type: "tool.started", eventId: "evt_late_start", toolCallId: "late_command", displayName: "Run command", kind: "command" })];
    const completion = { type: "tool.completed", eventId: "evt_late_end", threadId: "thread_native", occurredAt,
      toolCallId: "late_command", outcome: "success", preview: "printf ok", previewKind: "command", detail: "Working directory: projects/demo" };
    expect(AgentThreadEventSchema.safeParse(completion).success).toBe(true);
    const ended = AgentThreadEventSchema.parse(completion);
    const terminal = event({ type: "thread.completed", eventId: "evt_late_done", outcome: "completed" });
    for (const live of [false, true]) {
      const fake = fakeStore(live ? initial : [...initial, ended, terminal]);
      const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store });
      const received: CanonicalProviderRunEvent[] = [];
      const collect = (async () => { for await (const item of adapter.start(input())) {
        received.push(item);
        if (live && item.type === "agent.activity" && item.status === "running") fake.publish([ended, terminal]);
      } })();
      await collect;
      const activities = received.filter(item => item.type === "agent.activity");
      expect(activities).toHaveLength(2);
      expect(activities[1]).toMatchObject({ activityId: "late_command", kind: "command", status: "completed", preview: "printf ok", previewKind: "command", detail: "Working directory: projects/demo" });
    }
  });

  it("projects captured provider media as a canonical assistant attachment", async () => {
    const fake = fakeStore([
      event({
        type: "assistant.attachment",
        eventId: "evt_artifact",
        attachment: {
          id: "attachment_codex_fixture",
          kind: "image",
          label: "whale.png",
          path: "data/chat-artifacts/codex/sha256/fixture.png",
          mimeType: "image/png",
          sizeBytes: 12,
        },
      }),
      event({ type: "thread.completed", eventId: "evt_artifact_complete", outcome: "completed" }),
    ]);
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store });
    const received: CanonicalProviderRunEvent[] = [];

    for await (const item of adapter.start(input())) received.push(item);

    expect(received).toContainEqual({
      type: "assistant.attachment",
      attachment: expect.objectContaining({
        id: "attachment_codex_fixture",
        path: "data/chat-artifacts/codex/sha256/fixture.png",
      }),
    });
  });

  it("recovers a paginated exact-run transcript through a fresh adapter without admitting a new turn", async () => {
    const fake = fakeStore([]);
    const first = event({ type: "assistant.text.delta", eventId: "evt_page_one", messageId: "msg_final", delta: "first " });
    const second = event({ type: "assistant.text.delta", eventId: "evt_page_two", messageId: "msg_final", delta: "second" });
    fake.getThread.mockResolvedValueOnce({ ...snapshot([first]), events: { items: [first], hasMore: true, limit: 200, nextCursor: first.eventId } });
    fake.getThread.mockResolvedValueOnce(snapshot([second,
      event({ type: "thread.completed", eventId: "evt_recovered", outcome: "completed" }),
    ]));
    const fresh = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store });
    const recovered = await fresh.recover!({ owner, runId: "run_coding",
      state: fresh.parseState({ conversationId: "thread_native", runId: "run_coding", replayAfter: "evt_boundary" }),
      signal: new AbortController().signal,
    });
    expect(recovered).toEqual({ outcome: "completed", messages: [{ messageId: "msg_final", text: "first second" }] });
    expect(fake.createThread).not.toHaveBeenCalled();
    expect(fake.acceptTurn).not.toHaveBeenCalled();
    expect(fake.getThread).toHaveBeenLastCalledWith(expect.objectContaining({ userId: owner.ownerId }), "thread_native", "evt_page_one");
  });

  it("masks credentials in recovered Codex text while preserving private paths", async () => {
    const fake = fakeStore([
      event({ type: "assistant.text.delta", eventId: "evt_recover_a", messageId: "msg_final", delta: "Open /home/matrix/home/apps/chart.png. ACCESS_TO" }),
      event({ type: "assistant.text.delta", eventId: "evt_recover_b", messageId: "msg_final", delta: "KEN=qa-fake-2058" }),
      event({ type: "thread.completed", eventId: "evt_recover_done", outcome: "completed" }),
    ]);
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store });
    const recovered = await adapter.recover!({ owner, runId: "run_coding",
      state: adapter.parseState({ conversationId: "thread_native", runId: "run_coding", replayAfter: "evt_boundary" }),
      signal: new AbortController().signal,
    });
    expect(recovered?.messages).toEqual([{ messageId: "msg_final",
      text: "Open /home/matrix/home/apps/chart.png. [redacted credential]" }]);
  });

  it("does not recover another turn's final from an old compatible state", async () => {
    const fake = fakeStore([
      event({ type: "turn.accepted", eventId: "evt_new_run", turnId: "turn_new", clientRequestId: "req_new", acceptedAt: occurredAt }),
      event({ type: "thread.completed", eventId: "evt_new_done", outcome: "completed" }),
    ]);
    const fresh = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store });
    const state = fresh.parseState({ conversationId: "thread_native" });
    expect(await fresh.recover!({ owner, runId: "run_coding", state, signal: new AbortController().signal })).toBeNull();
  });

  it("recovers persisted final content when terminal delivery is lost without replaying the prompt", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fake = fakeStore([]);
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store });
    const received: CanonicalProviderRunEvent[] = [];
    let settled = false;
    const task = (async () => {
      for await (const item of adapter.start(input({ signal: controller.signal }))) received.push(item);
    })().finally(() => { settled = true; });
    try {
      await vi.advanceTimersByTimeAsync(0);
      fake.getThread.mockResolvedValue(snapshot([
        event({ type: "assistant.text.delta", eventId: "evt_recovered_text", messageId: "msg_final", delta: "Recovered final." }),
        event({ type: "thread.completed", eventId: "evt_recovered_final", outcome: "completed" }),
      ]));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(settled).toBe(true);
      expect(received.filter((item) => item.type === "assistant.delta" && item.messageId === "msg_final")
        .map((item) => item.delta).join("")).toBe("Recovered final.");
      expect(received.filter((item) => item.type === "run.completed")).toHaveLength(1);
      expect(fake.createThread).toHaveBeenCalledTimes(1);
      expect(fake.acceptTurn).not.toHaveBeenCalled();
    } finally {
      controller.abort();
      await task;
      vi.useRealTimers();
    }
  });

  it("routes Pi through the shared coding seam with its exact model and enforceable sandbox", async () => {
    const createThread = vi.fn(async () => ({
      snapshot: {
        ...snapshot([event({ type: "thread.completed", eventId: "evt_pi_complete", outcome: "completed" })]),
        thread: { ...snapshot([]).thread, providerId: "pi" },
      },
      existing: false,
    }));
    const store = {
      createThread,
      acceptTurn: vi.fn(),
      getThread: vi.fn(),
      abortThread: vi.fn(),
      submitApproval: vi.fn(),
      registerEventSink: vi.fn(() => ({ dispose: vi.fn() })),
    } as unknown as CodingAgentThreadStore & CodingAgentTurnStore;
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "pi", threads: store });

    for await (const _event of adapter.start(input({
      selection: { instanceId: "pi_default", model: "anthropic:claude-sonnet-5" },
    }))) {
      // Consume completed run.
    }

    expect(adapter.driverKind).toBe("pi");
    expect(createThread).toHaveBeenCalledWith(
      expect.objectContaining({ userId: owner.ownerId }),
      expect.objectContaining({
        providerId: "pi",
        model: "anthropic:claude-sonnet-5",
        approvalPolicy: "on_request",
        sandboxMode: "workspace_write",
      }),
    );
  });

  // Supervised Pi and OpenCode ask before shell and file changes (approval bridges),
  // but Plan mode still plans without changing anything.
  it.each([
    ["pi", "pi_default", "pi", "default", "workspace_write"],
    ["pi", "pi_default", "pi", "review", "read_only"],
    ["opencode", "opencode_default", "opencode", "default", "workspace_write"],
    ["opencode", "opencode_default", "opencode", "review", "read_only"],
  ] as const)(
    "routes %s (%s, %s mode) through the shared coding seam with its exact model and enforceable sandbox",
    async (providerId, instanceId, driverKind, interactionMode, sandboxMode) => {
    const createThread = vi.fn(async () => ({
      snapshot: {
        ...snapshot([event({ type: "thread.completed", eventId: "evt_pi_complete", outcome: "completed" })]),
        thread: { ...snapshot([]).thread, providerId },
      },
      existing: false,
    }));
    const store = {
      createThread,
      acceptTurn: vi.fn(),
      getThread: vi.fn(),
      abortThread: vi.fn(),
      submitApproval: vi.fn(),
      registerEventSink: vi.fn(() => ({ dispose: vi.fn() })),
    } as unknown as CodingAgentThreadStore & CodingAgentTurnStore;
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId, threads: store });

    for await (const _event of adapter.start(input({
      selection: { instanceId, model: "anthropic:claude-sonnet-5" },
      interactionMode,
    }))) {
      // Consume completed run.
    }

    expect(adapter.driverKind).toBe(driverKind);
    expect(createThread).toHaveBeenCalledWith(
      expect.objectContaining({ userId: owner.ownerId }),
      expect.objectContaining({
        providerId,
        model: "anthropic:claude-sonnet-5",
        approvalPolicy: "on_request",
        sandboxMode,
      }),
    );
    },
  );

  it.each(["auto", "full_access"])("still refuses OpenCode %s permission mode", async (permissionMode) => {
    const store = {
      createThread: vi.fn(),
      acceptTurn: vi.fn(),
      getThread: vi.fn(),
      abortThread: vi.fn(),
      submitApproval: vi.fn(),
      registerEventSink: vi.fn(() => ({ dispose: vi.fn() })),
    } as unknown as CodingAgentThreadStore & CodingAgentTurnStore;
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "opencode", threads: store });
    await expect((async () => {
      for await (const _event of adapter.start(input({
        selection: { instanceId: "opencode_default", model: "anthropic:claude-sonnet-5" },
        permissionMode,
      }))) {
        // Must not start.
      }
    })()).rejects.toThrow();
    expect(store.createThread).not.toHaveBeenCalled();
  });

  it.each([
    ["supervised", "on_request", "workspace_write"],
    ["auto", "on_failure", "workspace_write"],
    ["full_access", "never", "full_access"],
  ] as const)(
    "passes %s permission mode to the Codex runtime as %s/%s",
    async (permissionMode, approvalPolicy, sandboxMode) => {
      const createThread = vi.fn(async () => ({
        snapshot: snapshot([event({
          type: "thread.completed",
          eventId: `evt_complete_${permissionMode}`,
          outcome: "completed",
        })]),
        existing: false,
      }));
      const store = {
        createThread,
        acceptTurn: vi.fn(),
        getThread: vi.fn(),
        abortThread: vi.fn(),
        submitApproval: vi.fn(),
        registerEventSink: vi.fn(() => ({ dispose: vi.fn() })),
      } as unknown as CodingAgentThreadStore & CodingAgentTurnStore;
      const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: store });

      for await (const _event of adapter.start(input({ permissionMode }))) {
        // Consume the completed Run.
      }

      expect(createThread).toHaveBeenCalledWith(
        expect.objectContaining({ userId: owner.ownerId }),
        expect.objectContaining({ approvalPolicy, sandboxMode }),
      );
    },
  );

  // Figma 3b.3: OpenCode reports finished tools, so its own event times date the steps (observedAt); other
  // providers stream live and keep receipt time (the Codex case below asserts no observedAt).
  it("carries OpenCode's own step times as observedAt", async () => {
    const at = (value: AgentThreadEvent, iso: string) => ({ ...value, occurredAt: iso }) as AgentThreadEvent;
    const store = {
      createThread: vi.fn(async () => ({
        snapshot: {
          ...snapshot([
            at(event({ type: "tool.started", eventId: "evt_read_start", toolCallId: "tool_read", displayName: "Read file", kind: "dynamic_tool" }), "2026-08-26T00:00:01.000Z"),
            at(event({ type: "tool.completed", eventId: "evt_read_end", toolCallId: "tool_read", outcome: "success" }), "2026-08-26T00:00:04.500Z"),
            at(event({ type: "tool.started", eventId: "evt_cmd_start", toolCallId: "tool_cmd", displayName: "Run command", kind: "command" }), "2026-08-26T00:00:05.000Z"),
            event({ type: "thread.completed", eventId: "evt_oc_complete", outcome: "completed" }),
          ]),
          thread: { ...snapshot([]).thread, providerId: "opencode" },
        },
        existing: false,
      })),
      acceptTurn: vi.fn(), getThread: vi.fn(), abortThread: vi.fn(), submitApproval: vi.fn(),
      registerEventSink: vi.fn(() => ({ dispose: vi.fn() })),
    } as unknown as CodingAgentThreadStore & CodingAgentTurnStore;
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "opencode", threads: store });

    const events = [];
    for await (const candidate of adapter.start(input({ selection: { instanceId: "opencode_default", model: "opencode:big-pickle" } }))) events.push(candidate);

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "agent.activity", activityId: "tool_read", status: "running", observedAt: "2026-08-26T00:00:01.000Z" }),
      expect.objectContaining({ type: "agent.activity", activityId: "tool_read", status: "completed", observedAt: "2026-08-26T00:00:04.500Z" }),
      expect.objectContaining({ type: "agent.activity", activityId: "tool_cmd", status: "running", observedAt: "2026-08-26T00:00:05.000Z" }),
    ]));
  });

  it("projects a typed Codex tool lifecycle through the provider-neutral activity seam", async () => {
    const fake = fakeStore([]);
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store });

    queueMicrotask(() => fake.publish([
      event({
        type: "tool.started",
        eventId: "evt_command_started",
        toolCallId: "tool_command",
        displayName: "Run focused tests",
        kind: "command",
        preview: "bun run test tests/desktop/canonical-chat-presentation.test.ts",
        previewKind: "command",
      }),
      event({
        type: "tool.output",
        eventId: "evt_command_output",
        toolCallId: "tool_command",
        text: "failed at /Users/private/project with API_TOKEN=secret-value",
        truncated: false,
      }),
      event({
        type: "tool.completed",
        eventId: "evt_command_failed",
        toolCallId: "tool_command",
        outcome: "failed",
      }),
      event({ type: "thread.completed", eventId: "evt_complete", outcome: "failed" }),
    ]));

    const events = [];
    for await (const candidate of adapter.start(input())) events.push(candidate);

    expect(events).toEqual([
      { type: "state.updated", state: { conversationId: "thread_native", runId: "run_coding" } },
      {
        type: "agent.activity",
        activityId: "tool_command",
        kind: "command",
        label: "Run focused tests",
        status: "running",
        preview: "bun run test tests/desktop/canonical-chat-presentation.test.ts",
        previewKind: "command",
      },
      {
        type: "agent.activity",
        activityId: "tool_command",
        kind: "command",
        label: "Run focused tests",
        status: "failed",
        summary: "Command failed.",
        preview: "bun run test tests/desktop/canonical-chat-presentation.test.ts",
        previewKind: "command",
      },
      { type: "run.completed", outcome: "failed" },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret-value|API_TOKEN|\/Users\/private|tool\.output/);
  });

  it.each([false, true])("keeps only protected results through live and snapshot replay (sealed=%s)", async (sealed) => {
    const started = event({ type: "tool.started", eventId: "evt_details_start", toolCallId: "tool_details", displayName: "Run command", kind: "command", preview: "bun run test", previewKind: "command", detail: "Working directory: projects/demo" });
    const protectedOutput = sealed ? sealToolOutput(Buffer.alloc(32, 4), "tool_details", "12 tests passed") : undefined;
    const output = event({ type: "tool.output", eventId: "evt_details_output", toolCallId: "tool_details", text: "12 tests passed", truncated: false, ...(protectedOutput ? { protectedOutput } : {}) });
    const completed = event({ type: "tool.completed", eventId: "evt_details_end", toolCallId: "tool_details", outcome: "success" });
    const done = event({ type: "thread.completed", eventId: "evt_details_done", outcome: "completed" });
    for (const live of [false, true]) {
      const store = fakeStore(live ? [] : [started, output, completed, done]);
      const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: store.store, toolOutputKey: Buffer.alloc(32, 4) });
      const events: CanonicalProviderRunEvent[] = [];
      const collect = (async () => { for await (const value of adapter.start(input())) events.push(value); })();
      if (live) {
        await vi.waitFor(() => expect(store.createThread).toHaveBeenCalled());
        store.publish([started, output, completed, done]);
      }
      await collect;
      expect(events).toContainEqual({ type: "tool.output", toolCallId: "tool_details", text: "Tool output is private to its owner.", truncated: false, ...(protectedOutput ? { protectedOutput } : {}) });
      expect(JSON.stringify(events)).not.toContain("12 tests passed");
    }
  });

  it.each(["pi", "opencode"] as const)("protects %s results without discarding owner output", async (providerId) => {
    for (const live of [false, true]) {
      for (const available of [false, true]) {
        const key = Buffer.alloc(32, 6);
        const output = event({ type: "tool.output", eventId: "evt_other_output", toolCallId: "tool_other", text: "private-result-17", truncated: true });
        const done = event({ type: "thread.completed", eventId: "evt_other_done", outcome: "completed" });
        const store = fakeStore(live ? [] : [output, done]);
        store.createThread.mockImplementation(async () => ({ snapshot: { ...snapshot(live ? [] : [output, done]), thread: { ...snapshot([]).thread, providerId } }, existing: false }));
        const adapter = createCanonicalCodingChatProviderAdapter({ providerId, threads: store.store, ...(available ? { toolOutputKey: key } : {}) });
        const events: CanonicalProviderRunEvent[] = [];
        const collect = (async () => { for await (const value of adapter.start(input({ selection: { instanceId: `${providerId}_default`, model: "test-model" } }))) events.push(value); })();
        if (live) {
          await vi.waitFor(() => expect(store.createThread).toHaveBeenCalled());
          store.publish([output, done]);
        }
        await collect;
        const result = events.find((value) => value.type === "tool.output");
        expect(result).toMatchObject({ type: "tool.output", text: "Tool output is private to its owner.", truncated: true });
        expect(JSON.stringify(events)).not.toContain("private-result-17");
        if (result?.type !== "tool.output") throw new Error("Missing output");
        if (available) expect(openToolOutput(key, "tool_other", result.protectedOutput)).toBe("private-result-17");
        else expect(result.protectedOutput).toBeUndefined();
      }
    }
  });

  it("streams normalized Codex events from the shared Gateway thread seam", async () => {
    const started = event({
      type: "terminal.bound",
      eventId: "evt_terminal",
      terminalSessionId: "terminal_native",
      terminalSessionCreatedAt: occurredAt,
    });
    const fake = fakeStore([started]);
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store });

    queueMicrotask(() => fake.publish([
      event({ type: "assistant.text.delta", eventId: "evt_delta", messageId: "msg_native", delta: "done" }),
      event({ type: "file.changed", eventId: "evt_file", path: "src/index.ts", changeKind: "updated" }),
      event({ type: "thread.completed", eventId: "evt_complete", outcome: "completed" }),
    ], {
      inputTokens: 100,
      outputTokens: 24,
      cachedInputTokens: 32,
      reasoningOutputTokens: 8,
    }));

    const events = [];
    for await (const candidate of adapter.start(input())) events.push(candidate);

    expect(events).toEqual([
      { type: "state.updated", state: { conversationId: "thread_native", runId: "run_coding" } },
      { type: "terminal.bound", terminalSessionId: "terminal_native", terminalSessionCreatedAt: occurredAt },
      { type: "assistant.delta", messageId: "msg_native", delta: "done" },
      expect.objectContaining({ type: "resource.changed", resourceKind: "file", changeKind: "updated" }),
      {
        type: "run.completed",
        outcome: "completed",
        provider: "openai",
        tokenUsage: {
          inputTokens: 100,
          outputTokens: 24,
          cachedInputTokens: 32,
          reasoningOutputTokens: 8,
        },
      },
    ]);
    expect(fake.createThread).toHaveBeenCalledTimes(1);
  });

  it("preserves the bounded approval decisions needed by canonical Chat controls", async () => {
    const fake = fakeStore([]);
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store });

    queueMicrotask(() => fake.publish([
      event({
        type: "approval.requested",
        eventId: "evt_approval",
        approval: {
          approvalId: "appr_command",
          threadId: "thread_native",
          title: "Run command",
          safeDescription: "Run a medium-risk command.",
          risk: "medium",
          actionKind: "command",
          allowedDecisions: ["approve", "approve_for_session", "decline"],
          correlationId: "corr_command",
        },
      }),
      event({
        type: "approval.resolved",
        eventId: "evt_approval_resolved",
        approvalId: "appr_command",
        decision: "approve_for_session",
      }),
      event({ type: "thread.completed", eventId: "evt_complete", outcome: "aborted" }),
    ]));

    const events = [];
    for await (const candidate of adapter.start(input())) events.push(candidate);

    expect(events).toContainEqual({
      type: "approval.requested",
      approvalId: "appr_command",
      title: "Run command",
      risk: "medium",
      allowedDecisions: ["approve", "approve_for_session", "decline"],
    });
    expect(events).toContainEqual({
      type: "approval.resolved",
      approvalId: "appr_command",
      decision: "approve_for_session",
    });
  });

  it("separates distinct Codex assistant message items for Markdown rendering", async () => {
    const fake = fakeStore([]);
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store });

    queueMicrotask(() => fake.publish([
      event({
        type: "assistant.text.delta",
        eventId: "evt_commentary",
        messageId: "msg_commentary",
        delta: "I'll run the requested command.",
      }),
      event({
        type: "assistant.text.completed",
        eventId: "evt_commentary_complete",
        messageId: "msg_commentary",
      }),
      event({
        type: "assistant.text.delta",
        eventId: "evt_final",
        messageId: "msg_final",
        delta: "# Verification\n\n- Complete",
      }),
      event({
        type: "assistant.text.completed",
        eventId: "evt_final_complete",
        messageId: "msg_final",
      }),
      event({ type: "thread.completed", eventId: "evt_complete", outcome: "completed" }),
    ]));

    const events = [];
    for await (const candidate of adapter.start(input())) events.push(candidate);

    expect(events[0]).toEqual({ type: "state.updated", state: { conversationId: "thread_native", runId: "run_coding" } });
    expect(events.at(-1)).toEqual({ type: "run.completed", outcome: "completed" });
    expect(events.filter((item) => item.type === "assistant.delta" && item.messageId === "msg_commentary")
      .map((item) => item.delta).join("")).toBe("I'll run the requested command.");
    expect(events.filter((item) => item.type === "assistant.delta" && item.messageId === "msg_final")
      .map((item) => item.delta).join("")).toBe("# Verification\n\n- Complete");
  });

  it("resumes the same persisted Codex thread with Standard on the existing runner wire", async () => {
    const accepted = event({
      type: "turn.accepted",
      eventId: "evt_accepted",
      turnId: "turn_native",
      clientRequestId: "req_coding",
      acceptedAt: occurredAt,
    });
    const completed = event({ type: "thread.completed", eventId: "evt_complete", outcome: "completed" });
    const fake = fakeStore([accepted, completed]);
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store });

    const events = [];
    for await (const candidate of adapter.resume!({
      ...input({ selection: { instanceId: "codex_default", model: "gpt-5.6-sol", options: [
        { id: "effort", value: "low" }, { id: "service_tier", value: "priority" },
      ] } }),
      resumeState: { conversationId: "thread_native" },
    })) events.push(candidate);
    expect(events).toEqual([
      { type: "state.updated", state: { conversationId: "thread_native", runId: "run_coding", replayAfter: "evt_accepted" } },
      { type: "run.completed", outcome: "completed" },
    ]);
    expect(fake.acceptTurn).toHaveBeenCalledWith(
      expect.objectContaining({ userId: owner.ownerId }),
      "thread_native",
      expect.objectContaining({ message: "ship it", modelOptions: [
        { id: "effort", value: "low" }, { id: "service_tier", value: "default" },
      ] }),
    );

    await adapter.cancel!({
      owner,
      chatId: "chat_coding",
      runId: "run_coding",
      state: { conversationId: "thread_native" },
    });
    expect(fake.abortThread).toHaveBeenCalledWith(
      expect.objectContaining({ userId: owner.ownerId }),
      "thread_native",
      "req_coding",
      { runRequestId: "req_coding" },
    );
  });

  it("cancels the persisted async continuation instead of the original native turn", async () => {
    const fake = fakeStore([]);
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store });
    await adapter.cancel!({ owner, chatId: "chat_coding", runId: "run_coding",
      state: { conversationId: "thread_native", runId: "run_async_answer" } });
    expect(fake.abortThread).toHaveBeenCalledWith(
      expect.objectContaining({ userId: owner.ownerId }), "thread_native", "req_coding",
      { runRequestId: "req_async_answer" },
    );
  });

  it("starts a fresh backing thread when a failed initial coding run is not resumable", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-chat-stale-coding-thread-"));
    let startCount = 0;
    const threads = createCodingAgentThreadStore({
      homePath,
      providers: [{
        providerId: "opencode",
        startThread({ thread, now, nextEventId }) {
          startCount += 1;
          if (startCount === 1) throw new Error("fixture initial provider launch failed");
          return {
            events: [
              {
                type: "assistant.text.delta",
                eventId: nextEventId(),
                threadId: thread.id,
                occurredAt: now().toISOString(),
                messageId: "msg_fresh_reply",
                delta: "Recovered.",
              },
              {
                type: "thread.completed",
                eventId: nextEventId(),
                threadId: thread.id,
                occurredAt: now().toISOString(),
                outcome: "completed",
              },
            ],
            resumeState: { conversationId: "provider_conversation_fresh" },
          };
        },
        resumeTurn: vi.fn(),
      }],
      relationValidator: {
        validateCreate: async () => undefined,
        validateThread: async () => undefined,
      },
      now: () => new Date(occurredAt),
    });
    try {
      const failed = await threads.createThread({ userId: owner.ownerId, source: "configured-container" }, {
        providerId: "opencode",
        prompt: "initial prompt",
        mode: "default",
        clientRequestId: "req_failed_initial",
      });
      const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "opencode", threads });
      const events = [];

      for await (const candidate of adapter.resume!({
        ...input({
          selection: { instanceId: "opencode_default", model: "cloudflare:@cf/zai-org/glm-5.3-flash" },
        }),
        resumeState: { conversationId: failed.snapshot.thread.id },
      })) events.push(candidate);

      expect(failed.snapshot.thread.status).toBe("failed");
      expect(startCount).toBe(2);
      expect(events[0]).toMatchObject({
        type: "state.updated",
        state: { runId: "run_coding" },
      });
      expect(events[0]?.type === "state.updated" ? events[0].state.conversationId : undefined)
        .not.toBe(failed.snapshot.thread.id);
      expect(events.slice(1)).toEqual([
        { type: "assistant.delta", messageId: "msg_fresh_reply", delta: "Recovered." },
        { type: "run.completed", outcome: "completed" },
      ]);
    } finally {
      await threads.shutdownTurns();
      await rm(homePath, { recursive: true, force: true });
    }
  });

  it("steers only the registered active canonical Run through the legacy thread seam", async () => {
    const fake = fakeStore([]);
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store });
    const iterator = adapter.start(input())[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: { type: "state.updated", state: { conversationId: "thread_native", runId: "run_coding" } },
    });
    await expect(adapter.steer!({
      owner,
      chatId: "chat_coding",
      runId: "run_coding",
      turnId: "cturn_coding",
      clientRequestId: "req_coding_steer",
      prompt: "Focus on the failing test.",
      parts: [{ type: "text", text: "Focus on the failing test." }],
    })).resolves.toBeUndefined();
    expect(fake.steerTurn).toHaveBeenCalledWith(
      expect.objectContaining({ userId: owner.ownerId }),
      "thread_native",
      {
        message: "Focus on the failing test.",
        clientRequestId: "req_coding_steer",
      },
    );
    await expect(adapter.steer!({
      owner,
      chatId: "chat_coding",
      runId: "run_other",
      turnId: "cturn_other",
      clientRequestId: "req_coding_steer_other",
      prompt: "Stale.",
      parts: [{ type: "text", text: "Stale." }],
    })).rejects.toThrow("steering Run unavailable");

    fake.publish([event({ type: "thread.completed", eventId: "evt_steer_complete", outcome: "completed" })]);
    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: { type: "run.completed", outcome: "completed" },
    });
    await expect(iterator.next()).resolves.toEqual({ done: true, value: undefined });
    await expect(adapter.steer!({
      owner,
      chatId: "chat_coding",
      runId: "run_coding",
      turnId: "cturn_coding",
      clientRequestId: "req_coding_steer_terminal",
      prompt: "Too late.",
      parts: [{ type: "text", text: "Too late." }],
    })).rejects.toThrow("steering Run unavailable");
  });

  it("submits canonical approval decisions through the same persisted coding thread", async () => {
    const fake = fakeStore([event({
      type: "approval.requested",
      eventId: "evt_approval",
      approval: {
        approvalId: "appr_command",
        threadId: "thread_native",
        title: "Run command",
        safeDescription: "The agent wants to run a workspace command.",
        risk: "medium",
        actionKind: "command",
        allowedDecisions: ["approve_for_session", "decline"],
        correlationId: "corr_command",
      },
    })]);
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store });

    await adapter.submitApproval!({
      owner,
      chatId: "chat_coding",
      runId: "run_coding",
      approvalId: "appr_command",
      decision: "approve_for_session",
      clientRequestId: "req_approval",
      state: { conversationId: "thread_native" },
    });

    expect(fake.submitApproval).toHaveBeenCalledWith(
      expect.objectContaining({ userId: owner.ownerId }),
      "thread_native",
      "appr_command",
      { decision: "approve_for_session", clientRequestId: "req_approval", correlationId: "corr_command" },
    );
  });

  it("uses live sink events when the bounded snapshot no longer contains the accepted marker", async () => {
    let sink: Sink | undefined;
    const accepted = event({
      type: "turn.accepted",
      eventId: "evt_live_accepted",
      turnId: "turn_native",
      clientRequestId: "req_coding",
      acceptedAt: occurredAt,
    });
    const completed = event({ type: "thread.completed", eventId: "evt_live_complete", outcome: "completed" });
    const stale = event({
      type: "assistant.text.delta",
      eventId: "evt_stale_delta",
      messageId: "msg_stale",
      delta: "stale",
    });
    const store = {
      createThread: vi.fn(),
      acceptTurn: vi.fn(async () => {
        sink?.({ ownerId: owner.ownerId, threadId: "thread_native", events: [accepted, completed] });
        return {
          threadId: "thread_native",
          turnId: "turn_native",
          status: "accepted" as const,
          acceptedAt: occurredAt,
        };
      }),
      getThread: vi.fn(async () => snapshot([stale])),
      abortThread: vi.fn(),
      registerEventSink: vi.fn((candidate: Sink) => {
        sink = candidate;
        return { dispose: vi.fn() };
      }),
    } as unknown as CodingAgentThreadStore & CodingAgentTurnStore;
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: store });

    const events = [];
    for await (const candidate of adapter.resume!({
      ...input(),
      resumeState: { conversationId: "thread_native" },
    })) events.push(candidate);

    expect(events).toEqual([
      { type: "state.updated", state: { conversationId: "thread_native", runId: "run_coding" } },
      { type: "run.completed", outcome: "completed" },
    ]);
  });

  it("drains a healthy long Codex stream without treating total event IDs as backlog", async () => {
    let sink: Sink | undefined;
    const store = {
      createThread: vi.fn(async () => {
        let next = 0;
        const publishBatch = () => {
          const events = Array.from({ length: Math.min(10, 1_100 - next) }, (_, offset) => event({
            type: "assistant.text.delta",
            eventId: `evt_long_${next + offset}`,
            messageId: "msg_native",
            delta: "x",
          }));
          next += events.length;
          sink?.({ ownerId: owner.ownerId, threadId: "thread_native", events });
          if (next < 1_100) {
            setTimeout(publishBatch, 0);
          } else {
            setTimeout(() => sink?.({
              ownerId: owner.ownerId,
              threadId: "thread_native",
              events: [event({
                type: "thread.completed",
                eventId: "evt_long_complete",
                outcome: "completed",
              })],
            }), 0);
          }
        };
        setTimeout(publishBatch, 0);
        return { snapshot: snapshot([]), existing: false };
      }),
      acceptTurn: vi.fn(),
      getThread: vi.fn(),
      abortThread: vi.fn(),
      registerEventSink: vi.fn((candidate: Sink) => {
        sink = candidate;
        return { dispose: vi.fn() };
      }),
    } as unknown as CodingAgentThreadStore & CodingAgentTurnStore;
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: store });
    const events = [];

    for await (const candidate of adapter.start(input({ signal: AbortSignal.timeout(5_000) }))) {
      events.push(candidate);
    }

    expect(events.filter((candidate) => candidate.type === "assistant.delta")
      .map((candidate) => candidate.type === "assistant.delta" ? candidate.delta : "")
      .join("")).toBe("x".repeat(1_100));
    expect(events.at(-1)).toEqual({ type: "run.completed", outcome: "completed" });
  });

  it("coalesces a burst of assistant deltas so a healthy steered Run reaches completion", async () => {
    let sink: Sink | undefined;
    const burst = Array.from({ length: 501 }, (_, index) => event({
      type: "assistant.text.delta",
      eventId: `evt_overflow_${index}`,
      messageId: "msg_native",
      delta: "x",
    }));
    burst.push(event({
      type: "thread.completed",
      eventId: "evt_burst_completed",
      outcome: "completed",
    }));
    const store = {
      createThread: vi.fn(async () => {
        setTimeout(() => {
          sink?.({ ownerId: owner.ownerId, threadId: "thread_native", events: burst });
        }, 0);
        return { snapshot: snapshot([]), existing: false };
      }),
      acceptTurn: vi.fn(),
      getThread: vi.fn(),
      abortThread: vi.fn(),
      registerEventSink: vi.fn((candidate: Sink) => {
        sink = candidate;
        return { dispose: vi.fn() };
      }),
    } as unknown as CodingAgentThreadStore & CodingAgentTurnStore;
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: store });

    const events = [];
    for await (const candidate of adapter.start(input({ signal: AbortSignal.timeout(1_000) }))) {
      events.push(candidate);
    }

    expect(events.filter((candidate) => candidate.type === "assistant.delta")
      .map((candidate) => candidate.type === "assistant.delta" ? candidate.delta : "")
      .join("")).toBe("x".repeat(501));
    expect(events.at(-1)).toEqual({ type: "run.completed", outcome: "completed" });
  });

  it("still fails closed when an undrained Provider event backlog exceeds the byte cap", async () => {
    let sink: Sink | undefined;
    const oversized = Array.from({ length: 600 }, (_, index) => event({
      type: "assistant.text.delta",
      eventId: `evt_oversized_${index}`,
      messageId: "msg_native",
      delta: "x".repeat(4_000),
    }));
    const store = {
      createThread: vi.fn(async () => {
        setTimeout(() => {
          sink?.({ ownerId: owner.ownerId, threadId: "thread_native", events: oversized });
        }, 0);
        return { snapshot: snapshot([]), existing: false };
      }),
      acceptTurn: vi.fn(),
      getThread: vi.fn(),
      abortThread: vi.fn(),
      registerEventSink: vi.fn((candidate: Sink) => {
        sink = candidate;
        return { dispose: vi.fn() };
      }),
    } as unknown as CodingAgentThreadStore & CodingAgentTurnStore;
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: store });

    await expect(async () => {
      for await (const _event of adapter.start(input({ signal: AbortSignal.timeout(1_000) }))) {
        // consume
      }
    }).rejects.toThrow("event buffer exceeded");
  });
});

describe("canonical coding input round trip", () => {
  it("preserves structured questions and forwards the exact native input correlation", async () => {
    const requested = event({ type: "user_input.requested", eventId: "evt_input", request: {
      requestId: "req_native_input", threadId: "thread_native", title: "Choose", safeDescription: "Pick a color", correlationId: "corr_native",
      questions: [{ questionId: "color", header: "Color", question: "Which color?", options: [{ label: "Blue", description: "Ocean" }], allowOther: true, secret: false }],
    } });
    const store = fakeStore([requested]);
    const submitInput = vi.fn(async () => snapshot([]));
    Object.assign(store.store, { submitInput });
    const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: store.store });
    const stream = adapter.start(input());
    await stream.next();
    expect((await stream.next()).value).toMatchObject({ type: "input.requested", questions: [{ questionId: "color" }], safeDescription: "Pick a color" });
    await adapter.submitInput!({ owner, chatId: "chat_coding", runId: "run_coding", requestId: "req_native_input", clientRequestId: "req_answer", structuredAnswers: { color: ["Blue"] }, state: { conversationId: "thread_native", runId: "run_coding" } });
    expect(submitInput).toHaveBeenCalledWith({ userId: owner.ownerId, source: "configured-container" }, "thread_native", "req_native_input", expect.objectContaining({ correlationId: "corr_native", structuredAnswers: { color: ["Blue"] } }));
    await stream.return(undefined);
  });
});

import { BackgroundProjectionDetached } from "../../packages/gateway/src/chat/background-run-control.js";

it("detaches a live Codex projection on gateway shutdown without cancelling native work", async () => {
  const fake = fakeStore([]);
  const controller = new AbortController();
  const provider = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store });
  const stream = provider.start(input({ signal: controller.signal }))[Symbol.asyncIterator]();
  expect((await stream.next()).value.type).toBe("state.updated");
  const pending = stream.next();
  controller.abort(new BackgroundProjectionDetached());
  expect((await pending).done).toBe(true);
  expect(fake.abortThread).not.toHaveBeenCalled();
});


it.each([false, true])("projects child evidence identically for live=%s and replay", async (live) => {
  const child = event({ type: "subagent.activity", eventId: "evt_child", activityId: "child_activity",
    subagent: { agentId: "agent_child", parentAgentId: "agent_parent", name: "Research", status: "waiting", task: "Review tests" },
  });
  const done = event({ type: "thread.completed", eventId: "evt_done", outcome: "completed" });
  const fake = fakeStore(live ? [] : [child, done]);
  const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: fake.store });
  if (live) queueMicrotask(() => fake.publish([child, done]));
  const result: CanonicalProviderRunEvent[] = [];
  for await (const item of adapter.start(input())) result.push(item);
  expect(result.filter((item) => item.type === "agent.activity")).toEqual([
    expect.objectContaining({ activityId: "child_activity", kind: "delegation", status: "running", subagent: child.type === "subagent.activity" ? child.subagent : undefined }),
  ]);
  expect(result.some((item) => item.type === "assistant.delta")).toBe(false);
});
