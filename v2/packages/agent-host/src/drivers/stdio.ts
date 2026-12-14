import { spawn } from "node:child_process";
import { z } from "zod";
import { failure, type ProviderSession, type Terminal } from "../provider/ProviderAdapter.ts";

export type Send = (frame: object) => void;
export type Receive = (raw: unknown) => void | Promise<void>;
type Start = (send: Send, finish: (status: "completed" | "interrupted") => void) => Receive;

export const runLines = (input: ProviderSession, args: readonly string[], start: Start): Promise<Terminal> =>
  new Promise((resolve) => {
    if (input.signal.aborted) return resolve({ status: "interrupted" });
    if (input.fork || input.images.length) {
      return resolve({
        status: "failed",
        failure: {
          class: "harness_error",
          message: "This driver supports text in the main chat only.",
          retryable: false,
          resetAt: null,
        },
      });
    }
    const child = spawn(input.binary, args, { cwd: input.cwd, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const limit = 4 * 1024 * 1024;
    let closed = false;
    let pending = 0;
    let buffer = "";
    let timer: NodeJS.Timeout;
    const finish = (result: Terminal) => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      input.signal.removeEventListener("abort", abort);
      child.stdin.destroy();
      if (child.exitCode === null && child.signalCode === null && child.pid) {
        child.kill("SIGTERM");
        const force = setTimeout(() => child.kill("SIGKILL"), 1500);
        force.unref();
        child.once("exit", () => clearTimeout(force));
      }
      resolve(result);
    };
    const abort = () => finish({ status: "interrupted" });
    const fail = (reason: unknown) => finish({ status: "failed", failure: failure(reason) });
    const timeout = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => fail(new Error("Agent timed out")), ms);
    };
    const send = (frame: object) => {
      if (closed) return;
      const line = JSON.stringify(frame) + "\n";
      if (child.stdin.writableLength + Buffer.byteLength(line) > limit) throw new Error("Output limit");
      child.stdin.write(line);
    };
    input.signal.addEventListener("abort", abort, { once: true });
    child.once("error", fail);
    child.stdin.on("error", fail);
    child.stdout.on("error", fail);
    child.once("close", () => fail(new Error("Agent exited")));
    timeout(30000);
    try {
      const receive = start(send, (status) => finish({ status }));
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (part: string) => {
        buffer += part;
        try {
          let end = buffer.indexOf("\n");
          while (end >= 0) {
            if (closed) return;
            if (end > limit || pending >= 32) throw new Error("Agent frame limit");
            const line = buffer.slice(0, end).trim();
            buffer = buffer.slice(end + 1);
            if (line) {
              timeout(30 * 60_000);
              const frame: unknown = JSON.parse(line);
              const action = receive(frame);
              if (action) {
                pending++;
                void action.catch(fail).finally(() => {
                  pending--;
                });
              }
            }
            end = buffer.indexOf("\n");
          }
          if (buffer.length > limit) throw new Error("Agent frame limit");
        } catch (error) {
          fail(error);
        }
      });
    } catch (error) {
      fail(error);
    }
  });

const envelope = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string().max(512), z.int()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});
type Id = string | number;
export type Rpc = {
  request: (method: string, params: object, reply: (result: unknown) => void) => void;
  notify: (method: string) => void;
};
type Handle = (
  method: string,
  params: unknown,
  id: Id | undefined,
  respond: (result: object) => void,
) => void | Promise<void>;

export const rpcLines = (send: Send, start: (rpc: Rpc) => Handle): Receive => {
  const pending = new Map<Id, (result: unknown) => void>();
  let seq = 0;
  const jsonrpc = "2.0";
  const handle = start({
    request(method, params, reply) {
      if (pending.size >= 32) throw new Error("Too many requests");
      const id = ++seq;
      pending.set(id, reply);
      send({ jsonrpc, id, method, params });
    },
    notify: (method) => send({ jsonrpc, method }),
  });
  return (raw) => {
    const { id, method, params, result, error } = envelope.parse(raw);
    if (method) {
      if (id !== undefined && method !== "session/request_permission") {
        send({ jsonrpc, id, error: { code: -32601, message: "Method not supported" } });
        return;
      }
      return handle(method, params, id, (value) => send({ jsonrpc, id, result: value }));
    }
    if (id === undefined || error !== undefined || result === undefined) throw new Error("Agent request failed");
    const reply = pending.get(id);
    if (!reply) throw new Error("Unexpected reply");
    pending.delete(id);
    reply(result);
  };
};
