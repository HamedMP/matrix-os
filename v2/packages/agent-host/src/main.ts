#!/usr/bin/env node
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { claude } from "./adapters/ClaudeAdapterV2.ts";
import { codex } from "./adapters/CodexAdapterV2.ts";
import { ChatCommand, SessionId, SubscribeChat } from "./chat.ts";
import { Orchestrator } from "./orchestration/Orchestrator.ts";
import { HostError } from "./tools/errors.ts";
import { toolRoutes } from "./tools/router.ts";

process.umask(0o077);
const host = new Orchestrator(process.env.MATRIX_CORE_HOME ?? join(homedir(), ".matrix"), {
  "claude-code": claude,
  codex,
});
const routes = toolRoutes(host);
const maxLine = 16 * 1024 * 1024;
const subscriptions = new Map<SessionId, () => void>();
const Request = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.int(), z.string().max(128)]),
  method: z.string(),
  params: z.unknown().optional(),
});

let waitingForDrain = false;
function send(message: object) {
  const writable = process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  if (!writable && !waitingForDrain) {
    waitingForDrain = true;
    process.stdin.pause();
    process.stdout.once("drain", () => {
      waitingForDrain = false;
      process.stdin.resume();
    });
  }
}
function reject(id: unknown, code: number, message: string) {
  send({ id, error: { code, message } });
}

async function route(line: string) {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch (error) {
    if (error instanceof SyntaxError) return reject(null, -32700, "Parse error");
    throw error;
  }
  const parsed = Request.safeParse(raw);
  if (!parsed.success) return reject(null, -32600, "Invalid request");
  const { id, method, params } = parsed.data;
  try {
    const tool = Object.hasOwn(routes, method) ? routes[method] : undefined;
    if (tool) return send({ id, result: await tool(params) });
    if (method === "subscribe") {
      const { sessionId, afterSeq } = SubscribeChat.parse(params);
      host.sink.session(sessionId);
      subscriptions.get(sessionId)?.();
      send({ id, result: { sessionId } });
      subscriptions.set(
        sessionId,
        host.sink.subscribe(sessionId, afterSeq, (item) => send({ method: "stream", params: { sessionId, item } })),
      );
      return;
    }
    if (method === "unsubscribe") {
      const { sessionId } = z.strictObject({ sessionId: SessionId }).parse(params);
      subscriptions.get(sessionId)?.();
      subscriptions.delete(sessionId);
      return send({ id, result: { ok: true } });
    }
    if (!ChatCommand.options.some((schema) => schema.shape.method.value === method))
      return reject(id, -32601, "Method not found");
    const command = ChatCommand.parse(parsed.data);
    send({ id, result: host.dispatch(command, await host.prepare(command)) });
  } catch (error) {
    if (error instanceof z.ZodError) return reject(id, -32602, "Invalid parameters");
    if (error instanceof HostError) return reject(id, -32001, error.message);
    if (error instanceof Error) return reject(id, -32000, "Chat request failed");
    throw error;
  }
}

let buffer = "";
let overflow = false;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  const lines = chunk.split("\n");
  for (const [index, line] of lines.entries()) {
    if (buffer.length + line.length > maxLine) overflow = true;
    if (!overflow) buffer += line;
    if (index === lines.length - 1) break;
    if (overflow) reject(null, -32600, "Request too large");
    else if (buffer.trim()) void route(buffer);
    buffer = "";
    overflow = false;
  }
});

const idle = setInterval(() => {
  if (host.busy || subscriptions.size > 0) lastActivity = Date.now();
  else if (Date.now() - lastActivity >= 300000) shutdown();
}, 30000);
let lastActivity = Date.now();
process.stdin.on("data", () => {
  lastActivity = Date.now();
});
let closed = false;
function shutdown() {
  if (closed) return;
  closed = true;
  clearInterval(idle);
  process.stdin.destroy();
  host.close();
}
process.stdin.once("end", shutdown);
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
