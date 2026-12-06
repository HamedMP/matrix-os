import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import type { OwnerBotDatabase } from "../../packages/gateway/src/bots/database.js";
import { MATRIX_BOT_INSTANCE_ID, MATRIX_BOT_SELECTION, type BotModelRoute } from "@matrix-os/contracts";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import type { ChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { CanonicalChatOrchestrator } from "../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry } from "../../packages/gateway/src/chat/provider-adapter.js";
import { createBotTaskOrchestrator } from "../../packages/gateway/src/bots/task-orchestrator.js";
import { createMatrixBotChatProviderAdapter } from "../../packages/gateway/src/bots/chat-adapter.js";
import { createBotBindingsRepository } from "../../packages/gateway/src/bots/repositories/bindings.js";
import { createBotSessionsRepository } from "../../packages/gateway/src/bots/repositories/sessions.js";
import { createBotCheckpointsRepository } from "../../packages/gateway/src/bots/repositories/checkpoints.js";
import { createBotStateTransactions } from "../../packages/gateway/src/bots/events.js";
import { createBotProcedureResolver } from "../../packages/gateway/src/bots/custom-procedure.js";
import { BotRuntimeRegistry, isManagedPiBinding } from "../../packages/gateway/src/bots/runtime-registry.js";
import { createBotRecipeCatalog } from "../../packages/gateway/src/bots/recipe-catalog.js";
import { createBotBrokerActions } from "../../packages/gateway/src/bots/broker-actions.js";
import { createSlackSummarySubmitter, type SlackMentionSummaries } from "../../packages/gateway/src/slack/mention-summary.js";
import { runBotTurn } from "../../packages/bot-runtime/src/loop.js";
import { createBotWorker, runCommandFromSpec } from "../../packages/bot-runtime/src/worker.js";
import { catalog } from "./chat-orchestrator-test-support.js";
export const SUMMARY_REPLY = "摘要：同事请求检查更改。\n建议待办：\n- [ ] 检查更改。\n来源：#tech；仅本次 thread，覆盖不完整。";
const sse = (text: string) => [
  ["message_start", { type: "message_start", message: { id: "msg_synthetic", type: "message", role: "assistant", content: [], model: "claude-sonnet-5", stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 0 } } }],
  ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
  ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
  ["content_block_stop", { type: "content_block_stop", index: 0 }],
  ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 30 } }],
  ["message_stop", { type: "message_stop" }],
].map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
const chatCompletionsSse = (text: string, model: string, finishReason: "stop" | "length") => {
  const chunk = { id: "chatcmpl_synthetic", object: "chat.completion.chunk", created: 1, model };
  return [
    { ...chunk, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: finishReason }] },
    { ...chunk, choices: [], usage: { prompt_tokens: 500, completion_tokens: 30, total_tokens: 530 } },
  ].map(value => `data: ${JSON.stringify(value)}\n\n`).join("") + "data: [DONE]\n\n";
};
/** Canonical queue, Bot adapter, Pi loop and broker with a fixture model route, host and SSE response. */
export async function summaryRuntime(db: Kysely<OwnerBotDatabase>, summaries: SlackMentionSummaries, ownerId: string, botId: string,
  reply: string | ((request: Record<string, unknown>) => string) = SUMMARY_REPLY,
  savedDefinition?: Pick<Parameters<typeof createBotProcedureResolver>[0], "agents" | "customRecipes">,
  route: BotModelRoute = { api: "anthropic-messages", modelId: "claude-sonnet-5", input: ["text"], contextWindow: 200000, maxOutputTokens: 8192 }, finishReason: "stop" | "length" = "stop") {
  const repository = new ChatRepository(db as unknown as Kysely<ChatDatabase>);
  const registry = new BotRuntimeRegistry();
  const recipes = createBotRecipeCatalog();
  const procedures = savedDefinition && createBotProcedureResolver({
    db, recipes, agents: savedDefinition.agents, customRecipes: savedDefinition.customRecipes,
  });
  const lifetime = new AbortController();
  const chatCompletions = route.api === "openai-completions";
  const modelRequests: Array<Record<string, unknown>> = [];
  let tasks: ReturnType<typeof createBotTaskOrchestrator>;
  const sessions = createBotSessionsRepository(db);
  const actions = createBotBrokerActions({ db, registry, sessions, checkpoints: createBotCheckpointsRepository(db),
    runs: { loadRunSpec: (binding, index) => tasks.runSource.loadRunSpec(binding, index),
      saveReviewResult: (binding, result) => tasks.runSource.saveReviewResult!(binding, result),
      readImageChunk: async () => { throw new Error("No images"); } },
    events: { publish: (binding, event) => tasks.eventSink.publish(binding, event) },
    tools: { effectClass: () => "write", dispatch: async () => { throw new Error("Unexpected tool"); } },
    inference: { homePath: "/synthetic", lifetime: lifetime.signal, revalidateBinding: async binding => {
      if (isManagedPiBinding(binding) || !await summaries.assertAuthorized(binding)) return false;
      await procedures?.revalidate(binding);
      return true;
    }, consumeReadonlyInference: (binding, digest) => summaries.consumeInference(binding, digest),
      resolveCredentials: async () => ({ env: { ANTHROPIC_AUTH_TOKEN: "synthetic", ANTHROPIC_BASE_URL: "https://relay.invalid" } }),
      fetchImpl: async (_url, init) => {
        const payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
        modelRequests.push(payload);
        const text = typeof reply === "function" ? reply(payload) : reply;
        return new Response(chatCompletions ? chatCompletionsSse(text, route.modelId, finishReason) : sse(text),
          { headers: { "content-type": "text/event-stream" } });
      } },
  });
  let runtimeHandle = "";
  let runId = "";
  let ordinaryWait: Promise<void> | undefined;
  const server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request)
        chunks.push(Buffer.from(chunk));
      const frame = { version: 1, requestId: randomUUID(), runtimeHandle, executionGeneration: "1",
        action: chatCompletions ? "inference.chat_completions" : "inference.messages",
        method: "POST", path: request.url, headers: {}, body: Buffer.concat(chunks).toString() };
      const result = await actions.handleFrame(frame) as {
        ok: boolean;
        body?: string;
      };
      response.writeHead(result.ok ? 200 : 403, { "content-type": "text/event-stream" });
      response.end(result.body ?? "denied");
    })().catch(error => { response.writeHead(500); response.end(); console.warn("Synthetic bridge failed", error.name); });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No bridge");
  const admission: Parameters<typeof createBotTaskOrchestrator>[0]["admission"] = {
    admit: async ({ group, ...input }) => {
      if (group) throw new Error("Private Slack summary fixture received a group admission");
      runtimeHandle = `runtime_${randomUUID().replaceAll("-", "")}`;
      runId = input.runId;
      registry.bind({ ...input, runtimeHandle, executionGeneration: "1", rootFingerprint: "f".repeat(64) });
      return { runtimeHandle, executionGeneration: "1", rootFingerprint: "f".repeat(64) };
    }, release: async (handle: string) => { registry.release(handle); actions.forgetRun(runId); }, startRenewal: () => ({ stop: async () => { } }) };
  const frame = async (action: Record<string, unknown>) => {
    const result = await actions.handleFrame({ version: 1, requestId: randomUUID(), runtimeHandle, executionGeneration: "1", runId, ...action }) as {
      ok: boolean;
      result: unknown;
    };
    if (!result.ok)
      throw new Error("Synthetic broker refused");
    return result.result as never;
  };
  tasks = createBotTaskOrchestrator({ expectedOwnerId: ownerId, slackSummaries: summaries, bindings: createBotBindingsRepository(db), transact: createBotStateTransactions(repository),
    agents: savedDefinition?.agents ?? { get: async () => ({ id: botId, name: "Personal Assistant", description: "", instructions: "Unrelated instruction", archived: false, selection: MATRIX_BOT_SELECTION, recipeRef: { recipeId: "personal-assistant", version: "2026-09-30.1" }, revision: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }) },
    recipes, resolveProcedure: procedures?.resolve, resolveRoute: async () => ({ route, accessSourceId: "matrix_included" }), admission, registry,
    client: { runBot: async (input) => {
        const binding = registry.lookupRun({ ...input, runId: input.command.runId })!;
        if (!binding.readonlySummary && ordinaryWait) {
          await ordinaryWait;
          return { ok: true, reply: { runId: input.command.runId, status: "completed", toolActions: 0, sessionRevision: 1 } };
        }
        if (binding.readonlyReviewBatched) {
          const worker = createBotWorker({
            bridgeOrigin: `http://127.0.0.1:${address.port}`,
            brokerFor: () => ({
              loadRun: reviewBatch => frame({ action: "bot.run.load", ...(reviewBatch === undefined ? {} : { reviewBatch }) }),
              saveReviewResult: async reviewResult => { await frame({ action: "bot.review.result", reviewResult }); },
              loadSession: async () => { throw new Error("A batch must not load session history"); },
              saveSession: async () => { throw new Error("A batch must not save session history"); },
              readImageChunk: async () => { throw new Error("A batch must not get images"); },
              tool: async () => { throw new Error("A batch must not call tools"); },
              event: async () => { throw new Error("A batch must not publish interim output"); },
            }),
          });
          return { ok: true, reply: await worker.handle(input.command) };
        }
        const spec = await tasks.runSource.loadRunSpec(binding);
        const outcome = await runBotTurn({ command: runCommandFromSpec(input.command.runId, spec, []), bridgeOrigin: `http://127.0.0.1:${address.port}`, signal: input.signal,
          broker: { loadSession: () => frame({ action: "bot.session.load" }), saveSession: session => frame({ action: "bot.session.save", session }), tool: tool => frame({ action: "bot.tool", tool }), event: async (event) => { await frame({ action: "bot.event", event }); } } });
        return { ok: true, reply: outcome };
      } },
  });
  const provider = createMatrixBotChatProviderAdapter({ orchestrator: tasks, summaries, stopRuntime: admission.release });
  const c = catalog();
  c.drivers[0]!.kind = "matrix_bot";
  c.instances[0]!.driverKind = "matrix_bot";
  c.instances[0]!.id = MATRIX_BOT_INSTANCE_ID;
  c.instances[0]!.models[0]!.id = "auto";
  const canonical = new CanonicalChatOrchestrator({ repository, catalog: { getCatalog: async () => c }, adapters: new CanonicalChatProviderRegistry([provider]) });
  summaries.attach(createSlackSummarySubmitter({ db, orchestrator: canonical }));
  return { canonical, repository, modelRequests, sessions, holdOrdinary() { let release!: () => void; ordinaryWait = new Promise<void>(resolve => { release = resolve; }); return release; }, async close() { await canonical.close(); lifetime.abort(); registry.shutdown(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); } };
}
