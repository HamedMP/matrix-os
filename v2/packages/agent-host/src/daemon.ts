import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, rmSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { ChatHostHello, type ComputerId } from "./chat.ts";
import type { Orchestrator } from "./orchestration/Orchestrator.ts";
import { serve } from "./serve.ts";

const address = (home: string) => join(home, "chat.sock");

async function checkComputer(id: ComputerId) {
  if (id === "cmp_this") return;
  const core = spawn(join(process.env.HOME ?? "", ".matrix/bin/matrix-core"), ["connect"], { timeout: 60000 });
  core.on("error", (error) => console.error("Chat identity check failed", error.message));
  core.stdin.on("error", (error) => console.error(error.message));
  core.stdin.write(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { generation: 1, framed: true } }) + "\n",
  );
  try {
    for await (const line of createInterface({ input: core.stdout })) {
      const reply: unknown = JSON.parse(line);
      const result = typeof reply === "object" && reply !== null ? Reflect.get(reply, "result") : null;
      if (ChatHostHello.parse(result).computerId !== id) throw new Error("Computer changed");
      return;
    }
    throw new Error("Computer unavailable");
  } finally {
    core.kill();
  }
}

async function dial(home: string) {
  const socket = createConnection(address(home));
  try {
    await once(socket, "connect");
    return socket;
  } catch (error) {
    socket.destroy();
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ECONNREFUSED"))
      return null;
    throw error;
  }
}

export async function connectHost(home: string, id: ComputerId) {
  await checkComputer(id);
  let socket = await dial(home);
  if (!socket) {
    const child = spawn(process.execPath, [process.argv[1] ?? join(import.meta.dirname, "main.ts"), "serve", id], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    for (let i = 0; i < 100 && !socket; i++) {
      await delay(100);
      socket = await dial(home);
    }
  }
  if (!socket) throw new Error("The agent host did not start.");
  const connected = socket;
  const stop = () => connected.destroy();
  process.stdout.once("error", stop);
  process.stdin.once("end", stop);
  process.stdin.once("error", stop);
  socket.on("error", (error) => console.error(error.message));
  socket.once("close", () => process.stdin.destroy());
  process.stdin.pipe(socket).pipe(process.stdout);
}

export function runHost(home: string, computerId: ComputerId, create: () => Orchestrator) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  // Only the lock holder may recover abandoned turns or replace a stale socket.
  const lock = new DatabaseSync(join(home, "chat-lock.db"));
  lock.exec("BEGIN EXCLUSIVE");
  rmSync(address(home), { force: true });
  const host = create();
  const clients = new Set<Socket>();
  const server = createServer((socket) => {
    clients.add(socket);
    socket.on("error", (error) => console.error("Chat connection closed", error.message));
    socket.write(JSON.stringify({ generation: 1, computerId }) + "\n");
    const disconnect = serve(host, socket, socket, computerId);
    socket.once("close", () => {
      clients.delete(socket);
      disconnect();
    });
  });
  server.maxConnections = 32;
  server.listen(address(home));
  let closed = false;
  const shutdown = () => {
    if (closed) return;
    closed = true;
    clearInterval(idle);
    server.close(() => lock.close());
    for (const socket of clients) socket.destroy();
    host.close();
  };
  let lastActive = Date.now();
  const idle = setInterval(() => {
    if (clients.size || host.busy) lastActive = Date.now();
    else if (Date.now() - lastActive >= 300000) shutdown();
  }, 10000);
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
