import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { ProviderAdapter, ProviderSession } from "../provider/ProviderAdapter.ts";
import { rpcLines, runLines, type Rpc } from "./stdio.ts";

const identifier = z.string().min(1).max(1024);
const initialize = z.object({
  protocolVersion: z.literal(1),
  agentCapabilities: z.object({ loadSession: z.boolean().optional() }),
});
const session = z.object({
  sessionId: identifier.optional(),
  models: z.object({ currentModelId: identifier }).nullish(),
  configOptions: z
    .array(z.object({ id: identifier, category: z.string().nullish(), currentValue: z.unknown().optional() }))
    .nullish(),
});
const permission = z.object({
  sessionId: identifier,
  toolCall: z.object({ title: z.string().nullish(), rawInput: z.unknown().optional() }),
  options: z.array(z.object({ kind: z.string(), optionId: identifier })).max(32),
});
const update = z.object({
  sessionId: identifier,
  update: z.object({
    sessionUpdate: z.string(),
    content: z.unknown().optional(),
    entries: z.unknown().optional(),
    toolCallId: identifier.optional(),
    title: z.string().nullish(),
    status: z.string().nullish(),
    rawInput: z.unknown().optional(),
  }),
});
const chunk = z.object({ type: z.literal("text"), text: z.string() });
const plan = z.array(z.object({ content: z.string(), status: z.enum(["pending", "in_progress", "completed"]) }));
const stop = z.object({ stopReason: z.string() });
const cancelled = { outcome: { outcome: "cancelled" } };

export const decidePermission = async (input: ProviderSession, id: string | null, raw: unknown) => {
  const request = permission.safeParse(raw).data;
  if (!id || request?.sessionId !== id || input.signal.aborted) return cancelled;
  const once = request.options.find((option) => option.kind === "allow_once");
  if (!once) return cancelled;
  const { title, rawInput } = request.toolCall;
  const description = [title, rawInput == null ? null : JSON.stringify(rawInput)].filter(Boolean).join("\n");
  if (!description.trim() || description.length > 131072) return cancelled;
  const allowed = await input.approve(description, input.signal);
  const choice = allowed ? once : request.options.find((option) => option.kind === "reject_once");
  if (!choice || input.signal.aborted) return cancelled;
  return { outcome: { outcome: "selected", optionId: choice.optionId } };
};

const stream = (input: ProviderSession) => {
  let index = 0;
  let previous = "";
  return (id: string, raw: unknown) => {
    const event = update.parse(raw);
    if (event.sessionId !== id) return;
    const item = event.update;
    const type = item.sessionUpdate;
    if (type !== previous) index++;
    previous = type;
    if (type === "agent_message_chunk" || type === "agent_thought_chunk") {
      const block = chunk.safeParse(item.content);
      if (block.success)
        input.delta(
          "block-" + index,
          type === "agent_message_chunk" ? "assistant_message" : "reasoning",
          block.data.text,
        );
    } else if (type === "plan") {
      const todos = plan.parse(item.entries);
      input.tool("plan", {
        name: "TodoWrite",
        title: "Plan",
        inputPreview: JSON.stringify({ todos }),
        status: "completed",
      });
    } else if ((type === "tool_call" || type === "tool_call_update") && item.toolCallId) {
      input.tool("tool-" + item.toolCallId, {
        ...(item.title ? { title: item.title } : {}),
        ...(item.rawInput == null ? {} : { inputPreview: JSON.stringify(item.rawInput) }),
        ...(item.status
          ? { status: item.status === "completed" ? "completed" : item.status === "failed" ? "failed" : "running" }
          : {}),
      });
    }
  };
};

export const acpAdapter =
  (args: readonly string[]): ProviderAdapter =>
  (input) =>
    runLines(input, args, (send, finish) =>
      rpcLines(send, (rpc: Rpc) => {
        let active: string | null = null;
        const receive = stream(input);
        rpc.request(
          "initialize",
          { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "matrix", version: "2" } },
          (response) => {
            const { agentCapabilities } = initialize.parse(response);
            const resume = input.nativeThreadId;
            if (resume && !agentCapabilities.loadSession) throw new Error("Cannot resume this agent");
            rpc.request(
              resume ? "session/load" : "session/new",
              {
                cwd: input.cwd,
                mcpServers: [],
                ...(resume ? { sessionId: resume } : {}),
              },
              (result) => {
                const details = session.parse(result);
                const sessionId = details.sessionId ?? resume;
                if (!sessionId || (resume && sessionId !== resume)) throw new Error("Session mismatch");
                const prompt = () => {
                  active = sessionId;
                  input.started(sessionId);
                  rpc.request(
                    "session/prompt",
                    { sessionId, prompt: [{ type: "text", text: input.text }] },
                    (value) => {
                      const { stopReason } = stop.parse(value);
                      if (stopReason === "end_turn") finish("completed");
                      else if (stopReason === "cancelled") finish("interrupted");
                      else throw new Error("Agent stopped early");
                    },
                  );
                };
                const model = input.selection.model;
                const option = details.configOptions?.find(
                  (entry) => entry.category === "model" || entry.id === "model",
                );
                if (model === "default" || option?.currentValue === model || details.models?.currentModelId === model)
                  prompt();
                else if (option)
                  rpc.request("session/set_config_option", { sessionId, configId: option.id, value: model }, prompt);
                else rpc.request("session/set_model", { sessionId, modelId: model }, prompt);
              },
            );
          },
        );
        return (method, params, requestId, respond) => {
          if (method === "session/update" && active) receive(active, params);
          if (method === "session/request_permission" && requestId !== undefined)
            return decidePermission(input, active, params).then(respond);
        };
      }),
    );

export const opencode = acpAdapter(["acp"]);
export const cursor = acpAdapter(["acp"]);
export const fx = acpAdapter(["acp"]);
export const kiro = acpAdapter(["acp", "--agent-engine=v3", "--auth-method=cli"]);
export const antigravity = acpAdapter([
  "acp",
  "--gemini-dir",
  process.env.GEMINI_HOME ?? join(homedir(), ".gemini"),
  "--app-data-dir",
  "antigravity-acp",
]);
