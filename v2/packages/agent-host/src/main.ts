#!/usr/bin/env node
import { homedir } from "node:os";
import { join } from "node:path";
import { claude } from "./adapters/ClaudeAdapterV2.ts";
import { codex } from "./adapters/CodexAdapterV2.ts";
import { ComputerId } from "./chat.ts";
import { Orchestrator } from "./orchestration/Orchestrator.ts";
import { serve } from "./serve.ts";
import { connectHost, runHost } from "./daemon.ts";

process.umask(0o077);
const home = process.env.MATRIX_CORE_HOME ?? join(homedir(), ".matrix");
const create = () => new Orchestrator(home, { "claude-code": claude, codex });

if (process.argv[2] === "connect") {
  await connectHost(home, ComputerId.parse(process.argv[3]));
} else if (process.argv[2] === "serve") {
  runHost(home, ComputerId.parse(process.argv[3]), create);
} else {
  const host = create();
  const disconnect = serve(host, process.stdin, process.stdout);
  let closed = false;
  function shutdown() {
    if (closed) return;
    closed = true;
    disconnect();
    process.stdin.destroy();
    host.close();
  }
  process.stdin.once("end", shutdown);
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
