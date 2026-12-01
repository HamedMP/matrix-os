import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { kernelOptions, type KernelEvent } from "@matrix-os/kernel";
import { createDispatcher, type Dispatcher, type SpawnFn } from "../../packages/gateway/src/dispatcher.js";
import { createKernelChatProviderAdapter } from "../../packages/gateway/src/chat/kernel-provider-adapter.js";
import { submitCanonicalApproval } from "../../packages/gateway/src/chat/approval-submission.js";
import type { CanonicalProviderRunEvent } from "../../packages/gateway/src/chat/provider-adapter.js";

// User outcome: in a kernel Chat, accepting tracked revisions asks the owner in the Chat
// and only runs on approval. Fault detected: the canonical Chat adapter never hands the
// dispatcher an approval callback, so the kernel gate silently denies every request.

const ACCEPT_TOOL = "mcp__matrix-os-ipc__document_accept_revisions";
const owner = { type: "personal" as const, ownerId: "owner_1" };
const homePaths: string[] = [];
const dispatchers: Dispatcher[] = [];

function makeHomePath(): string {
  const dir = resolve(mkdtempSync(join(tmpdir(), "kernel-chat-approval-")));
  mkdirSync(join(dir, "system"), { recursive: true });
  writeFileSync(join(dir, "system/config.json"), JSON.stringify({ kernel: { anthropicApiKey: "owner-test-key" } }));
  homePaths.push(dir);
  return dir;
}

type PreToolUseHook = (input: { tool_name: string; tool_input: unknown }) => Promise<{ hookSpecificOutput?: { permissionDecision?: string } }>;

/** Runs the real kernel option wiring and calls the PreToolUse gate the SDK would run. */
const spawnThroughKernelGate: SpawnFn = async function* (_message, config) {
  yield { type: "init", sessionId: "session_1" } as KernelEvent;
  const options = await kernelOptions(config);
  const entry = (options.hooks.PreToolUse as { matcher: string; hooks: PreToolUseHook[] }[])
    .find((candidate) => candidate.matcher.split("|").includes(ACCEPT_TOOL));
  if (!entry) throw new Error("document approval gate is not registered");
  const output = await entry.hooks[0]!({ tool_name: ACCEPT_TOOL, tool_input: { path: "docs/plan.docx", revisionIds: ["r1"] } });
  const allowed = output.hookSpecificOutput?.permissionDecision !== "deny";
  yield { type: "text", text: allowed ? "accepted" : "denied" } as KernelEvent;
  yield { type: "result", data: { result: allowed ? "accepted" : "denied", cost: 0, durationMs: 1, tokensIn: 1, tokensOut: 1 } } as KernelEvent;
};

function setup(adapterOptions: { approvalTimeoutMs?: number } = {}) {
  const homePath = makeHomePath();
  const dispatcher = createDispatcher({ homePath, spawnFn: spawnThroughKernelGate, maxConcurrency: 1,
    documentTools: { request: vi.fn() } });
  dispatchers.push(dispatcher);
  return { homePath, adapter: createKernelChatProviderAdapter({ dispatcher, homePath, ...adapterOptions }) };
}

function runInput(signal = new AbortController().signal) {
  return {
    owner, chatId: "chat_1", turnId: "turn_1", runId: "run_1",
    prompt: "Accept the revisions", parts: [{ type: "text" as const, text: "Accept the revisions" }],
    selection: { instanceId: "kernel_owner_anthropic_key", model: "claude-sonnet-5" },
    interactionMode: "default", permissionMode: "full_access", signal,
  };
}

async function collect(
  events: AsyncIterable<CanonicalProviderRunEvent>,
  onApproval: (event: Extract<CanonicalProviderRunEvent, { type: "approval.requested" }>) => void | Promise<void>,
) {
  const seen: CanonicalProviderRunEvent[] = [];
  for await (const event of events) {
    seen.push(event);
    if (event.type === "approval.requested") await onApproval(event);
  }
  return seen;
}

describe("kernel Chat owner approvals", () => {
  afterEach(async () => {
    for (const dispatcher of dispatchers.splice(0)) {
      if (dispatcher.db.$client.open) dispatcher.db.$client.close();
    }
    for (const homePath of homePaths.splice(0)) await rm(homePath, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
  });

  it("shows the owner a Chat approval and runs the gated tool only after they approve", async () => {
    const { adapter } = setup();
    const events = await collect(adapter.start(runInput()), async (request) => {
      // The real Chat approval route: the pending row is what the repository persisted from the event.
      await submitCanonicalApproval({
        repository: {
          getPendingApproval: async () => ({ allowedDecisions: request.allowedDecisions }) as never,
          getAdapterState: async () => null,
        },
        active: { owner, chatId: "chat_1", instanceId: "kernel_owner_anthropic_key", adapter },
      }, owner, "chat_1", "run_1", request.approvalId, { clientRequestId: "req_approve", decision: "approve" });
    });

    const requested = events.find((event) => event.type === "approval.requested");
    expect(requested).toMatchObject({ type: "approval.requested", risk: "high", allowedDecisions: ["approve", "decline"] });
    expect(requested && "title" in requested ? requested.title : "").toMatch(/revisions/i);
    expect(events).toContainEqual({ type: "approval.resolved", approvalId: (requested as { approvalId: string }).approvalId, decision: "approve" });
    expect(events).toContainEqual({ type: "assistant.delta", delta: "accepted" });
    expect(events.at(-1)).toMatchObject({ type: "run.completed", outcome: "completed" });
  });

  it("tells the agent the owner denied when they decline", async () => {
    const { adapter } = setup();
    const events = await collect(adapter.start(runInput()), (request) => adapter.submitApproval!({
      owner, chatId: "chat_1", runId: "run_1", approvalId: request.approvalId, decision: "decline", clientRequestId: "req_decline",
    }));
    expect(events).toContainEqual({ type: "assistant.delta", delta: "denied" });
  });

  it("refuses a decision from another owner or Chat and leaves the request pending", async () => {
    const { adapter } = setup({ approvalTimeoutMs: 200 });
    const events = await collect(adapter.start(runInput()), async (request) => {
      await expect(adapter.submitApproval!({ owner: { type: "personal", ownerId: "intruder" }, chatId: "chat_1", runId: "run_1",
        approvalId: request.approvalId, decision: "approve", clientRequestId: "req_x" })).rejects.toThrow();
      await expect(adapter.submitApproval!({ owner, chatId: "chat_2", runId: "run_1",
        approvalId: request.approvalId, decision: "approve", clientRequestId: "req_y" })).rejects.toThrow();
    });
    // No valid decision arrived: the bounded wait expires and the tool stays blocked.
    expect(events).toContainEqual({ type: "assistant.delta", delta: "denied" });
  });

  it("denies when the run is stopped while the owner has not answered", async () => {
    const { adapter } = setup();
    const controller = new AbortController();
    const events = await collect(adapter.start(runInput(controller.signal)), () => { controller.abort(); });
    expect(events.some((event) => event.type === "assistant.delta" && event.delta === "accepted")).toBe(false);
  });
});
