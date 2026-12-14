import type { Readable, Writable } from "node:stream";
import { z } from "zod";
import { ChatCommand, ChatRoute, type ComputerId, SessionId, SubscribeChat } from "./chat.ts";
import type { Orchestrator } from "./orchestration/Orchestrator.ts";
import { HostError } from "./tools/errors.ts";
import { toolRoutes } from "./tools/router.ts";

export function serve(host: Orchestrator, input: Readable, output: Writable, computerId?: ComputerId) {
  let closed = false;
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
    if (closed || output.destroyed) return;
    if (output.writableLength > 32 * 1024 * 1024) return output.destroy();
    const writable = output.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    if (!writable && !waitingForDrain) {
      waitingForDrain = true;
      input.pause();
      output.once("drain", () => {
        waitingForDrain = false;
        input.resume();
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
      if (computerId) {
        const target = ChatRoute.partial().parse(params);
        if (target.computerId && target.computerId !== computerId) throw new HostError("Wrong computer.");
        const session = z.object({ sessionId: SessionId.optional(), forkFrom: SessionId.nullish() }).parse(params);
        const targetSession = session.sessionId ?? session.forkFrom;
        if (targetSession && host.sink.session(targetSession).computerId !== computerId)
          throw new HostError("Wrong computer.");
      }
      const tool = Object.hasOwn(routes, method) ? routes[method] : undefined;
      if (tool) return send({ id, result: await tool(params) });
      if (method === "subscribe") {
        const { sessionId, afterSeq } = SubscribeChat.parse(params);
        host.sink.session(sessionId);
        subscriptions.get(sessionId)?.();
        if (subscriptions.size >= 256 && !subscriptions.has(sessionId)) throw new HostError("Too many chats.");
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
  input.setEncoding("utf8");
  input.on("data", (chunk: string) => {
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

  return () => {
    closed = true;
    for (const unsubscribe of subscriptions.values()) unsubscribe();
    subscriptions.clear();
  };
}
