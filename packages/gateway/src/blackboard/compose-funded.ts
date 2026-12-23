/**
 * A compose turn on Matrix AI (spec 2797 → Models and cost). The same eight
 * tool definitions as the kernel turn, driven by a bounded tool loop over the
 * funded relay, the path App AI and bots already use: each model request gets
 * a funded credential lease, waits in the funded admission queue (interactive
 * class), and carries the turn's claim key. The relay holds budget per request
 * and settles exact usage; aborting the turn cancels the request in flight.
 */
import { z } from "zod/v4";
import type { BlackboardToolDefinition } from "@matrix-os/kernel";
import { readResult } from "../app-ai/api-completion.js";
import type { FundedAdmissionQueue } from "../funded-ai/admission-queue.js";
import type { MatrixFundedCredentialProvider } from "../funded-ai-credential-manager.js";
import type { ComposeRoute } from "./compose-routing.js";

const MAX_STEPS = 24;
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_TOOL_RESULT = 16 * 1024;
const MAX_REPLY = 4_000;

export class ComposeModelError extends Error {
  /**
   * `invalid`: a single-shot model never gave a view or patch that could be saved.
   * `reason` is owner-safe: one of Matrix's fixed sentences, never model or owner text.
   */
  constructor(readonly code: "model" | "no_budget" | "invalid", readonly reason?: string) {
    super(code);
    this.name = "ComposeModelError";
  }
}

const AnthropicReply = z.object({
  stop_reason: z.string().nullable().optional(),
  content: z.array(z.union([
    z.object({ type: z.literal("text"), text: z.string().max(64_000) }),
    z.object({ type: z.literal("tool_use"), id: z.string().max(200), name: z.string().max(80), input: z.unknown() }),
    z.object({ type: z.string() }).passthrough(),
  ])).max(64),
  usage: z.object({ input_tokens: z.number().optional(), output_tokens: z.number().optional() }).partial().optional(),
});

const OpenAiReply = z.object({
  choices: z.array(z.object({
    finish_reason: z.string().nullable().optional(),
    message: z.object({
      content: z.string().max(64_000).nullable().optional(),
      tool_calls: z.array(z.object({ id: z.string().max(200), type: z.literal("function"), function: z.object({ name: z.string().max(80), arguments: z.string().max(64_000) }) })).max(32).optional(),
    }),
  })).length(1),
  usage: z.object({ prompt_tokens: z.number().optional(), completion_tokens: z.number().optional() }).partial().optional(),
});

interface Call {
  id: string;
  name: string;
  input: unknown;
}

export interface FundedComposeInput {
  route: ComposeRoute;
  turnId: string;
  system: string;
  prompt: string;
  tools: BlackboardToolDefinition[];
  signal: AbortSignal;
  provider: MatrixFundedCredentialProvider;
  admission?: FundedAdmissionQueue;
  fetchImpl?: typeof fetch;
}

async function runTool(tools: BlackboardToolDefinition[], call: Call): Promise<{ text: string; isError: boolean }> {
  const tool = tools.find((candidate) => candidate.name === call.name);
  if (!tool) return { text: "Unknown tool. Use only the blackboard tools.", isError: true };
  const result = await tool.handler(call.input);
  return { text: result.content.map((part) => part.text).join("\n").slice(0, MAX_TOOL_RESULT), isError: result.isError === true };
}

function parseArguments(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function runFundedComposeTurn(input: FundedComposeInput): Promise<{ text: string; tokensIn: number; tokensOut: number }> {
  const anthropic = input.route.api === "anthropic-messages";
  const toolSpecs = input.tools.map((tool) => {
    const schema = z.toJSONSchema(tool.schema);
    return anthropic
      ? { name: tool.name, description: tool.description, input_schema: schema }
      : { type: "function", function: { name: tool.name, description: tool.description, parameters: schema } };
  });
  const messages: unknown[] = anthropic
    ? [{ role: "user", content: input.prompt }]
    : [{ role: "system", content: input.system }, { role: "user", content: input.prompt }];
  let tokensIn = 0;
  let tokensOut = 0;

  async function send(): Promise<unknown> {
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
    const body = anthropic
      ? { model: input.route.modelId, max_tokens: input.route.maxOutputTokens, stream: false, system: input.system, tools: toolSpecs, messages }
      : { model: input.route.modelId, max_tokens: input.route.maxOutputTokens, stream: false, store: false, tools: toolSpecs, messages };
    const attempt = async (): Promise<Response> => {
      signal.throwIfAborted();
      const lease = await input.provider.getCredential({ requestClass: "interactive", signal });
      if (!lease.token || !lease.relayBaseUrl) throw new ComposeModelError("model");
      const base = lease.relayBaseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
      const headers = new Headers({ "content-type": "application/json", accept: "application/json", authorization: `Bearer ${lease.token}` });
      headers.set("x-matrix-funded-claim-key", `compose-${input.turnId}`);
      if (anthropic) headers.set("anthropic-version", "2023-06-01");
      return (input.fetchImpl ?? fetch)(`${base}/v1/${anthropic ? "messages" : "chat/completions"}`, {
        method: "POST", headers, body: JSON.stringify(body), redirect: "error", signal,
      });
    };
    const response = input.admission
      ? await input.admission.run<Response>({ requestClass: "interactive", signal }, async () => {
        const result = await attempt();
        if (result.status === 429 && result.headers.has("x-matrix-funded-reason")) {
          await result.body?.cancel();
          return { kind: "busy" };
        }
        return { kind: "done", value: result };
      })
      : await attempt();
    if (!response.ok) {
      await response.body?.cancel();
      throw new ComposeModelError(response.status === 402 ? "no_budget" : "model");
    }
    return readResult(response, signal);
  }

  for (let step = 0; step < MAX_STEPS; step += 1) {
    const payload = await send();
    let text = "";
    let calls: Call[];
    if (anthropic) {
      const reply = AnthropicReply.safeParse(payload);
      if (!reply.success) throw new ComposeModelError("model");
      tokensIn += reply.data.usage?.input_tokens ?? 0;
      tokensOut += reply.data.usage?.output_tokens ?? 0;
      messages.push({ role: "assistant", content: reply.data.content });
      calls = reply.data.content.flatMap((part) => part.type === "tool_use" ? [part as Call] : []);
      text = reply.data.content.flatMap((part) => part.type === "text" ? [(part as { text: string }).text] : []).join("");
    } else {
      const reply = OpenAiReply.safeParse(payload);
      if (!reply.success) throw new ComposeModelError("model");
      const message = reply.data.choices[0]!.message;
      tokensIn += reply.data.usage?.prompt_tokens ?? 0;
      tokensOut += reply.data.usage?.completion_tokens ?? 0;
      messages.push({ role: "assistant", content: message.content ?? null, ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}) });
      calls = (message.tool_calls ?? []).map((call) => ({ id: call.id, name: call.function.name, input: parseArguments(call.function.arguments) }));
      text = message.content ?? "";
    }
    if (calls.length === 0) return { text: text.slice(0, MAX_REPLY), tokensIn, tokensOut };
    const results = [];
    for (const call of calls) {
      input.signal.throwIfAborted();
      results.push({ call, ...(await runTool(input.tools, call)) });
    }
    if (anthropic) {
      messages.push({ role: "user", content: results.map(({ call, text: content, isError }) => ({ type: "tool_result", tool_use_id: call.id, content, ...(isError ? { is_error: true } : {}) })) });
    } else {
      for (const { call, text: content } of results) messages.push({ role: "tool", tool_call_id: call.id, content });
    }
  }
  return { text: "", tokensIn, tokensOut };
}
