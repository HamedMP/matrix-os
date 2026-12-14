#!/usr/bin/env node
import { createInterface } from "node:readline";
import { z } from "zod";

const frame = z.object({
  method: z.string().optional(),
  type: z.string().optional(),
  id: z.int().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  result: z.object({ outcome: z.object({ optionId: z.string() }) }).optional(),
});
const send = (data: object) => process.stdout.write(JSON.stringify(data) + "\n");
const rpc = (data: object) => send({ jsonrpc: "2.0", ...data });
const sessionId = "test-session";
const notify = (method: string, params: object) => rpc({ method, params: { sessionId, ...params } });
const update = (value: object) => notify("session/update", { update: value });
const message = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Answer" } };
let promptId: number | undefined;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result, type } = frame.parse(JSON.parse(line));
  if (type === "get_state") {
    if (!process.argv.includes("--no-tools") || !process.argv.includes("--no-extensions")) process.exit(1);
    send({ type: "response", command: type, success: true, data: { sessionFile: "/test-session.jsonl" } });
  } else if (type === "prompt") {
    send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Answer" } });
    send({ type: "agent_end" });
  } else if (method === "initialize") {
    if (process.argv.includes("serve")) {
      if (!process.argv.includes("--disable-shell") || !process.argv.includes("--disable-write")) process.exit(1);
      rpc({ id, result: { schema: { fingerprint: "fixture" } } });
    } else rpc({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  } else if (method === "session/start") {
    rpc({ id, result: { session: { sessionId } } });
  } else if (method === "turn/start") {
    const turnId = params?.commandId;
    rpc({ id, result: {} });
    notify("item/completed", { item: { itemId: "one", revision: 1, turnId, kind: "agentMessage", text: "Answer" } });
    notify("turn/completed", { turnId, terminal: "completed" });
  } else if (method === "session/new" || method === "session/load") {
    if (method === "session/load") update(message);
    rpc({ id, result: { sessionId } });
  } else if (method === "session/prompt") {
    promptId = id;
    update({ sessionUpdate: "plan", entries: [{ content: "Build", status: "pending" }] });
    rpc({
      id: 42,
      method: "session/request_permission",
      params: {
        sessionId,
        toolCall: { title: "Test command" },
        options: [
          { kind: "allow_always", optionId: "always" },
          { kind: "allow_once", optionId: "once" },
        ],
      },
    });
  } else if (id === 42 && result?.outcome.optionId === "once") {
    update(message);
    rpc({ id: promptId, result: { stopReason: "end_turn" } });
  }
}
