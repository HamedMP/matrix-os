import { createHash } from "node:crypto";
import { ROUTED_REVIEW_INSTRUCTION } from "@matrix-os/contracts/slack-bridge";
import { expect, it, vi } from "vitest";
import { forwardBotInference } from "../../../packages/gateway/src/bots/broker-inference.js";
import type { BotRuntimeBinding } from "../../../packages/gateway/src/bots/runtime-registry.js";
import { createFundedAdmissionQueue } from "../../../packages/gateway/src/funded-ai/admission-queue.js";
import { createBotInferenceComposition } from "../../../packages/gateway/src/startup/bot-inference-composition.js";

// Exercise the real broker with only the network/credential boundary substituted.
const binding: BotRuntimeBinding = {
  runtimeHandle: `runtime_${"e".repeat(32)}`, executionGeneration: "6",
  ownerId: "guard_owner", botId: "bot_guard", chatId: "chat_guard",
  taskId: "task_guard", runId: "run_guard", rootFingerprint: "f".repeat(64),
  accessSourceId: "matrix_included", capabilities: [], requestClass: "interactive",
  route: { api: "anthropic-messages", modelId: "claude-sonnet-5", input: ["text"],
    contextWindow: 200_000, maxOutputTokens: 8_192 },
};

it.each([16_384, 0, -1, 8_192.5, "8192"])("rejects invalid output bound %s before relay dispatch", async maxTokens => {
  const fetchImpl = vi.fn(async () => new Response("event: message_stop\ndata: {}\n\n", { headers: { "content-type": "text/event-stream" } }));
  const result = await forwardBotInference({ version: 1, action: "inference.messages",
    requestId: "018f0ce5-7b4a-7f95-a7c8-acae0dc5c5d1", runtimeHandle: binding.runtimeHandle,
    executionGeneration: binding.executionGeneration, method: "POST", path: "/v1/messages?beta=true", headers: {},
    body: JSON.stringify({ model: binding.route.modelId, stream: true,
      messages: [{ role: "user", content: "synthetic" }], max_tokens: maxTokens }),
  }, binding, () => ({ allowed: true, accessSourceId: "matrix_included", allowedModelIds: [binding.route.modelId] }), {
    homePath: "/synthetic", lifetime: new AbortController().signal,
    resolveCredentials: async () => ({ env: { ANTHROPIC_AUTH_TOKEN: "synthetic", ANTHROPIC_BASE_URL: "https://relay.invalid" } }),
    fetchImpl: fetchImpl as typeof fetch,
  });
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(result.ok).toBe(false);
});

it("uses the registry route bound when a worker omits its output bound", async () => {
  const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    return new Response("event: message_stop\ndata: {}\n\n", { headers: { "content-type": "text/event-stream" } });
  });
  await forwardBotInference({ version: 1, action: "inference.messages",
    requestId: "018f0ce5-7b4a-7f95-a7c8-acae0dc5c5d1", runtimeHandle: binding.runtimeHandle,
    executionGeneration: binding.executionGeneration, method: "POST", path: "/v1/messages?beta=true", headers: {},
    body: JSON.stringify({ model: binding.route.modelId, stream: true, messages: [{ role: "user", content: "synthetic" }] }),
  }, binding, () => ({ allowed: true, accessSourceId: "matrix_included", allowedModelIds: [binding.route.modelId] }), {
    homePath: "/synthetic", lifetime: new AbortController().signal,
    resolveCredentials: async () => ({ env: { ANTHROPIC_AUTH_TOKEN: "synthetic", ANTHROPIC_BASE_URL: "https://relay.invalid" } }),
    fetchImpl: fetchImpl as typeof fetch,
  });
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).max_tokens).toBe(8_192);
});

it.each([8_192, 2_048])("preserves the explicit output bound %s", async output => {
  const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    new Response("done", { headers: { "content-type": "text/event-stream" } }));
  const body = JSON.stringify({ model: binding.route.modelId, stream: true, max_tokens: output });
  const result = await forwardBotInference({ version: 1, action: "inference.messages",
    requestId: "018f0ce5-7b4a-7f95-a7c8-acae0dc5c5d1", runtimeHandle: binding.runtimeHandle,
    executionGeneration: binding.executionGeneration, method: "POST", path: "/v1/messages?beta=true", headers: {}, body,
  }, binding, () => ({ allowed: true, accessSourceId: "matrix_included", allowedModelIds: [binding.route.modelId] }), {
    homePath: "/synthetic", lifetime: new AbortController().signal,
    resolveCredentials: async () => ({ env: { ANTHROPIC_AUTH_TOKEN: "synthetic", ANTHROPIC_BASE_URL: "https://relay.invalid" } }), fetchImpl: fetchImpl as typeof fetch,
  });
  expect(result.ok).toBe(true);
  expect(fetchImpl.mock.calls[0]?.[1]?.body).toBe(body);
});

it.each(["bounded", "oversized", "conflicting"] as const)("enforces GLM completion-token alias: %s", async kind => {
  const glm: BotRuntimeBinding = { ...binding, route: { ...binding.route, api: "openai-completions", modelId: "@cf/zai-org/glm-5.3-flash" } };
  const fetchImpl = vi.fn(async () => new Response("done", { headers: { "content-type": "text/event-stream" } }));
  const result = await forwardBotInference({ version: 1, action: "inference.chat_completions",
    requestId: "018f0ce5-7b4a-7f95-a7c8-acae0dc5c5d1", runtimeHandle: glm.runtimeHandle,
    executionGeneration: glm.executionGeneration, method: "POST", path: "/v1/chat/completions", headers: {},
    body: JSON.stringify({ model: glm.route.modelId, stream: true, max_completion_tokens: kind === "oversized" ? 16_384 : 8_192,
      ...(kind === "conflicting" ? { max_tokens: 8_192 } : {}) }),
  }, glm, () => ({ allowed: true, accessSourceId: "matrix_included", allowedModelIds: [glm.route.modelId] }), {
    homePath: "/synthetic", lifetime: new AbortController().signal,
    resolveCredentials: async () => ({ env: { ANTHROPIC_AUTH_TOKEN: "synthetic", ANTHROPIC_BASE_URL: "https://relay.invalid" } }), fetchImpl: fetchImpl as typeof fetch,
  });
  expect(result.ok).toBe(kind === "bounded");
  expect(fetchImpl).toHaveBeenCalledTimes(kind === "bounded" ? 1 : 0);
});

it.each([512 * 1024 + 1, 1024 * 1024, 1024 * 1024 + 1])("keeps the buffered Bot response byte cap at %s bytes", async bytes => {
  const responseBody = "x".repeat(bytes);
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(responseBody, { headers: { "content-type": "text/event-stream" } }));
  const result = await forwardBotInference({ version: 1, action: "inference.messages",
    requestId: "018f0ce5-7b4a-7f95-a7c8-acae0dc5c5d1", runtimeHandle: binding.runtimeHandle,
    executionGeneration: binding.executionGeneration, method: "POST", path: "/v1/messages?beta=true", headers: {},
    body: JSON.stringify({ model: binding.route.modelId, stream: true, max_tokens: 8192 }),
  }, binding, () => ({ allowed: true, accessSourceId: "matrix_included", allowedModelIds: [binding.route.modelId] }), {
    homePath: "/synthetic", lifetime: new AbortController().signal,
    resolveCredentials: async () => ({ env: { ANTHROPIC_AUTH_TOKEN: "synthetic", ANTHROPIC_BASE_URL: "https://relay.invalid" } }), fetchImpl,
  });
  expect(fetchImpl).toHaveBeenCalledOnce();
  if (bytes <= 1024 * 1024) {
    expect(result.ok).toBe(true);
    if (!result.ok || typeof result.body !== "string") throw new Error("Expected a buffered inference reply");
    expect(Buffer.byteLength(result.body)).toBe(bytes);
    expect(result.body === responseBody).toBe(true);
  } else expect(result).toMatchObject({ ok: false, error: "response_too_large" });
});

it("only gives an admitted readonly PR review the larger inference-body budget", async () => {
  const summary = { ...binding, readonlySummary: true as const, route: { ...binding.route, maxOutputTokens: 2048 } };
  const reference = "p".repeat(136 * 1024);
  const readonlyReviewDigest = createHash("sha256").update(reference).digest("hex");
  const review = { ...summary, readonlyReviewDigest };
  const forged = { ...binding, readonlyReviewDigest, route: summary.route };
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response("done", { headers: { "content-type": "text/event-stream" } }));
  const consumeReadonlyInference = vi.fn(async () => true);
  const instruction = { type: "text", text: ROUTED_REVIEW_INSTRUCTION };
  const patch = (text: string) => ({ type: "text", text });
  const invoke = (target: BotRuntimeBinding, content: unknown) => forwardBotInference({
    version: 1, action: "inference.messages", requestId: "018f0ce5-7b4a-7f95-a7c8-acae0dc5c5d1",
    runtimeHandle: target.runtimeHandle, executionGeneration: target.executionGeneration,
    method: "POST", path: "/v1/messages?beta=true", headers: {},
    body: JSON.stringify({ model: target.route.modelId, stream: true, max_tokens: 2048,
      messages: [{ role: "user", content }] }),
  }, target, () => ({ allowed: true, accessSourceId: "matrix_included", allowedModelIds: [target.route.modelId] }), {
    homePath: "/synthetic", lifetime: new AbortController().signal, fetchImpl, consumeReadonlyInference,
    resolveCredentials: async () => ({ env: { ANTHROPIC_AUTH_TOKEN: "synthetic", ANTHROPIC_BASE_URL: "https://relay.invalid" } }),
  });
  for (const [target, content] of [
    [summary, [instruction, patch(reference)]],
    [forged, [instruction, patch(reference)]],
    [review, [instruction]],
    [review, [instruction, patch(reference.slice(1))]],
    [review, [instruction, patch("Q" + reference.slice(1))]],
    [review, [patch("different instruction"), patch(reference)]],
    [review, [instruction, patch("p".repeat(192 * 1024))]],
    [review, [instruction, patch(reference), patch("unexpected extra context")]],
  ] as const) {
    await expect(invoke(target, content)).resolves.toMatchObject({ ok: false, error: "invalid_request" });
  }
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(consumeReadonlyInference).not.toHaveBeenCalled();
  await expect(invoke(review, [instruction, patch(reference)])).resolves.toMatchObject({ ok: true });
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(consumeReadonlyInference).toHaveBeenCalledOnce();
});

it("passes the exact current batch digest to the review ledger before sending a model request", async () => {
  const review: BotRuntimeBinding = {
    ...binding,
    readonlySummary: true,
    readonlyReviewBatched: true,
    readonlyReviewDigest: "f".repeat(64),
    route: { ...binding.route, maxOutputTokens: 2048 },
  };
  const batch = "Untrusted GitHub patch at the verified PR head.\n" + "p".repeat(136 * 1024);
  const expectedDigest = createHash("sha256").update(batch).digest("hex");
  let consumed = false;
  const consumeReadonlyInference = vi.fn(async (_binding: unknown, digest?: string) => {
    if (digest !== expectedDigest || consumed) return false;
    consumed = true;
    return true;
  });
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response("done", { headers: { "content-type": "text/event-stream" } }));
  const resolveCredentials = vi.fn(async () => ({ env: { ANTHROPIC_AUTH_TOKEN: "synthetic", ANTHROPIC_BASE_URL: "https://relay.invalid" } }));
  const reference = (text: string) => [{ type: "text", text: ROUTED_REVIEW_INSTRUCTION }, { type: "text", text }];
  const invoke = (override: Record<string, unknown>) => forwardBotInference({
    version: 1, action: "inference.messages", requestId: "018f0ce5-7b4a-7f95-a7c8-acae0dc5c5d1",
    runtimeHandle: review.runtimeHandle, executionGeneration: review.executionGeneration, method: "POST",
    path: "/v1/messages?beta=true", headers: {}, body: JSON.stringify({
      model: review.route.modelId, stream: true, max_tokens: 2048,
      messages: [{ role: "user", content: reference(batch) }], ...override,
    }),
  }, review, () => ({ allowed: true, accessSourceId: "matrix_included", allowedModelIds: [review.route.modelId] }), {
    homePath: "/synthetic", lifetime: new AbortController().signal, fetchImpl, resolveCredentials, consumeReadonlyInference,
  });
  await expect(invoke({ tools: [{ name: "write" }] })).resolves.toMatchObject({ ok: false, error: "invalid_request" });
  await expect(invoke({ messages: [{ role: "user", content: reference(batch).slice(1) }] }))
    .resolves.toMatchObject({ ok: false, error: "invalid_request" });
  expect(resolveCredentials).not.toHaveBeenCalled();
  expect(consumeReadonlyInference).not.toHaveBeenCalled();
  await expect(invoke({ messages: [{ role: "user", content: reference(batch.slice(1)) }] }))
    .resolves.toMatchObject({ ok: false, error: "action_denied" });
  expect(consumeReadonlyInference).toHaveBeenLastCalledWith(review, createHash("sha256").update(batch.slice(1)).digest("hex"));
  expect(fetchImpl).not.toHaveBeenCalled();
  await expect(invoke({})).resolves.toMatchObject({ ok: true });
  expect(consumeReadonlyInference).toHaveBeenLastCalledWith(review, expectedDigest);
  await expect(invoke({})).resolves.toMatchObject({ ok: false, error: "action_denied" });
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it("denies summary tools and enforces one gateway-owned inference even if the worker retries",async()=>{
 const summary={...binding,readonlySummary:true as const,route:{...binding.route,maxOutputTokens:2048}};
 let consumed=false;const consume=vi.fn(async()=>{if(consumed)return false;consumed=true;return true;});
 const fetchImpl=vi.fn<typeof fetch>(async()=>new Response("done",{headers:{"content-type":"text/event-stream"}}));
 const invoke=(tools:unknown[]=[])=>forwardBotInference({version:1,action:"inference.messages",requestId:"018f0ce5-7b4a-7f95-a7c8-acae0dc5c5d1",runtimeHandle:summary.runtimeHandle,executionGeneration:summary.executionGeneration,method:"POST",path:"/v1/messages?beta=true",headers:{},body:JSON.stringify({model:summary.route.modelId,stream:true,max_tokens:2048,messages:[{role:"user",content:"Untrusted source"}],tools})},summary,()=>({allowed:true,accessSourceId:"matrix_included",allowedModelIds:[summary.route.modelId]}),{homePath:"/synthetic",lifetime:new AbortController().signal,consumeReadonlyInference:consume,resolveCredentials:async()=>({env:{ANTHROPIC_AUTH_TOKEN:"synthetic",ANTHROPIC_BASE_URL:"https://relay.invalid"}}),fetchImpl});
 expect((await invoke([{name:"write_file",input_schema:{}}])).ok).toBe(false);
 expect(fetchImpl).not.toHaveBeenCalled();expect(consume).not.toHaveBeenCalled();
 expect((await invoke()).ok).toBe(true);
 expect((await invoke()).ok).toBe(false);
 expect(fetchImpl).toHaveBeenCalledTimes(1);
});

it.each([
  { reason: "slot_busy", authority: "current", error: null },
  { reason: "priority_queue", authority: "current", error: null },
  { reason: null, authority: "current", error: "provider_unavailable" },
  { reason: "unrecognized", authority: "current", error: "provider_unavailable" },
  { reason: "slot_busy", authority: "revoked", error: "action_denied" },
  { reason: "slot_busy", authority: "unavailable", error: "action_denied" },
] as const)(
  "retries only confirmed funded capacity refusals without reopening the Slack summary admission: $reason ($authority)",
  async ({ reason, authority, error }) => {
    const summary = { ...binding, readonlySummary: true as const, route: { ...binding.route, maxOutputTokens: 2048 } };
    let sourceAuthorized = true;
    let claimed = false;
    const consumeReadonlyInference = vi.fn(async () => {
      if (claimed) return false;
      claimed = true;
      return true;
    });
    const fetchImpl = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => {
        sourceAuthorized = authority !== "revoked";
        return new Response("busy", { status: 429, headers: reason ? { "x-matrix-funded-reason": reason } : {} });
      })
      .mockResolvedValueOnce(new Response("summary", { headers: { "content-type": "text/event-stream" } }));
    const fundedAdmission = createFundedAdmissionQueue({ sleep: async () => {} });
    const inference = createBotInferenceComposition({
      options: { homePath: "/synthetic", fundedAdmission },
      lifetime: new AbortController().signal,
      googleData: { authorize: async () => ({ allowed: true, googleOrigin: false }) },
      isolatedChat: undefined,
      chatgptPlan: undefined,
      revalidateSource: async candidate => {
        expect(candidate).toBe(summary);
        if (!sourceAuthorized) throw new Error("Slack summary authority unavailable");
      },
      procedures: { revalidate: async () => { throw new Error("The source authority must be used"); } },
      managedAdmission: { toolAuthority: async () => { throw new Error("Expected a recipe Bot"); } },
      managed: { recordFundedFailure: vi.fn() },
    });
    const invoke = () => forwardBotInference({
      version: 1, action: "inference.messages",
      requestId: "018f0ce5-7b4a-7f95-a7c8-acae0dc5c5d1", runtimeHandle: summary.runtimeHandle,
      executionGeneration: summary.executionGeneration, method: "POST", path: "/v1/messages?beta=true", headers: {},
      body: JSON.stringify({ model: summary.route.modelId, stream: true, max_tokens: 2048,
        messages: [{ role: "user", content: "Untrusted source" }] }),
    }, summary, () => ({ allowed: true, accessSourceId: "matrix_included", allowedModelIds: [summary.route.modelId] }), {
      ...inference, consumeReadonlyInference,
      revalidateBinding: authority === "unavailable" ? undefined : inference.revalidateBinding,
      resolveCredentials: async () => ({ env: {
        ANTHROPIC_AUTH_TOKEN: "synthetic", ANTHROPIC_BASE_URL: "https://relay.invalid",
      } }), fetchImpl,
    });
    try {
      expect(await invoke()).toMatchObject(error ? { ok: false, error } : { ok: true, body: "summary" });
      expect(consumeReadonlyInference).toHaveBeenCalledTimes(1);
      sourceAuthorized = true;
      expect(await invoke()).toMatchObject({ ok: false, error: "action_denied" });
      expect(fetchImpl).toHaveBeenCalledTimes(error ? 1 : 2);
    } finally {
      fundedAdmission.close();
    }
  },
);

it.each([
  {tools:[{name:"save_task"}]}, {tool_choice:"auto"}, {functions:[{name:"write"}]},
  {max_tokens:2049}, {messages:[{role:"assistant",content:"Old private history"},{role:"user",content:"summary"}]},
  {messages:[{role:"user",content:[{type:"image",source:{type:"base64",data:"AAAA",media_type:"image/png"}}]}]},
])("rejects unsupported readonly summary inference input %j before any spend",async override=>{
 const summary={...binding,readonlySummary:true as const,route:{...binding.route,maxOutputTokens:2048}};
 const fetchImpl=vi.fn<typeof fetch>();const consumeReadonlyInference=vi.fn(async()=>true);
 const result=await forwardBotInference({version:1,action:"inference.messages",requestId:"018f0ce5-7b4a-7f95-a7c8-acae0dc5c5d1",runtimeHandle:summary.runtimeHandle,executionGeneration:summary.executionGeneration,method:"POST",path:"/v1/messages?beta=true",headers:{},body:JSON.stringify({model:summary.route.modelId,stream:true,max_tokens:2048,messages:[{role:"user",content:"summary"}],...override})},summary,()=>({allowed:true,accessSourceId:"matrix_included",allowedModelIds:[summary.route.modelId]}),{homePath:"/synthetic",lifetime:new AbortController().signal,fetchImpl,consumeReadonlyInference});
 expect(result.ok).toBe(false);expect(fetchImpl).not.toHaveBeenCalled();expect(consumeReadonlyInference).not.toHaveBeenCalled();
});

it.each(["allowed", "revoked", "oversized"] as const)(
  "publishes a complete Slack summary with fresh authority and without a Slack lookup per provider event (%s)",
  async scenario => {
    const summary = {
      ...binding, readonlySummary: true as const,
      route: { ...binding.route, api: "openai-completions" as const, modelId: "@cf/zai-org/glm-5.3", maxOutputTokens: 2048 },
    };
    const deltas = Array.from({ length: scenario === "oversized" ? 1300 : 60 }, (_, i) =>
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: scenario === "oversized" ? "x".repeat(1024) : `word-${i} ` } }] })}\n\n`);
    let providerFinished = false;
    let checksDuringProviderBody = 0;
    let checkedAtCompletion = false;
    let sent = 0;
    const frames = [...deltas, "data: [DONE]\n\n"];
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent < frames.length) {
          controller.enqueue(new TextEncoder().encode(frames[sent++]));
        } else {
          providerFinished = true;
          controller.close();
        }
      },
    }, { highWaterMark: 0 });
    const capture = vi.fn(async () => null);
    const result = await forwardBotInference({
      version: 1, action: "inference.chat_completions", responseMode: "stream",
      requestId: "018f0ce5-7b4a-7f95-a7c8-acae0dc5c5d1", runtimeHandle: summary.runtimeHandle,
      executionGeneration: summary.executionGeneration, method: "POST", path: "/v1/chat/completions", headers: {},
      body: JSON.stringify({ model: summary.route.modelId, stream: true, max_completion_tokens: 2048,
        messages: [{ role: "user", content: "Summarize synthetic Slack discussion" }] }),
    }, summary, () => ({ allowed: true, accessSourceId: "matrix_included", allowedModelIds: [summary.route.modelId] }), {
      homePath: "/synthetic", lifetime: new AbortController().signal,
      consumeReadonlyInference: async () => true,
      chatAnalytics: { capture, cancel: vi.fn(), completed: vi.fn() },
      revalidateBinding: async () => {
        if (providerFinished) {
          checkedAtCompletion = true;
          return scenario !== "revoked";
        }
        if (sent > 0) checksDuringProviderBody += 1;
        return scenario !== "allowed" || checksDuringProviderBody < 10;
      },
      resolveCredentials: async () => ({ env: { ANTHROPIC_AUTH_TOKEN: "synthetic", ANTHROPIC_BASE_URL: "https://relay.invalid" } }),
      fetchImpl: async () => new Response(stream, { headers: { "content-type": "text/event-stream" } }),
    });
    expect(result.ok).toBe(true);
    if (!result.ok || typeof result.body === "string") throw new Error("Expected a broker stream");
    const delivered: string[] = [];
    const consume = async () => { for await (const frame of result.body) delivered.push(frame); };
    if (scenario === "allowed") {
      await consume();
      expect(delivered.join("")).toBe(frames.join(""));
      expect(checkedAtCompletion).toBe(true);
    } else {
      await expect(consume()).rejects.toThrow(scenario === "oversized" ? "response_too_large" : "Inference authority unavailable");
      expect(delivered).toEqual([]);
      if (scenario === "revoked") expect(checkedAtCompletion).toBe(true);
    }
    expect(checksDuringProviderBody).toBe(0);
    expect(capture).not.toHaveBeenCalled();
  },
);
