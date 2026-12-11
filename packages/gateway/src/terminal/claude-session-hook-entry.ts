import { connect } from "node:net";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ClaudeSessionStartRequestSchema } from "../coding-agents/terminal-launch-protocol.mjs";

async function readSessionStart() {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 128 * 1024) return undefined;
    chunks.push(chunk);
  }
  const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  if (!payload || typeof payload !== "object" || !("hook_event_name" in payload) ||
    payload.hook_event_name !== "SessionStart" || !("session_id" in payload) || !("cwd" in payload)) return undefined;
  const request = ClaudeSessionStartRequestSchema.safeParse({
    type: "claude-session-start", observation: { nativeSessionId: payload.session_id, cwd: payload.cwd },
  });
  if (!request.success) return undefined;
  const { nativeSessionId } = request.data.observation;
  const path = "transcript_path" in payload ? payload.transcript_path : undefined;
  const home = process.env.HOME;
  if (home && typeof path === "string" && dirname(dirname(path)) === join(home, ".claude", "projects")
    && basename(path) === nativeSessionId + ".jsonl") {
    const withPath = ClaudeSessionStartRequestSchema.safeParse({
      ...request.data, observation: { ...request.data.observation, transcriptPath: path },
    });
    if (withPath.success) return JSON.stringify(withPath.data) + "\n";
  }
  return JSON.stringify(request.data) + "\n";
}

function deliver(path: string, line: string) {
  return new Promise<boolean>(resolve => {
    const socket = connect(path, () => socket.write(line));
    const timeout = setTimeout(() => socket.destroy(), 250);
    let acknowledged = "";
    socket.setEncoding("utf8");
    socket.on("data", chunk => {
      acknowledged += chunk;
      if (acknowledged.length > 3 || acknowledged.endsWith("\n")) socket.destroy();
    });
    socket.on("error", () => socket.destroy());
    socket.once("close", () => { clearTimeout(timeout); resolve(acknowledged === "ok\n"); });
  });
}

async function report() {
  const path = process.env.MATRIX_TERMINAL_ROUTINE_SOCKET;
  if (!path) return;
  const line = await readSessionStart();
  if (!line) return;
  // The host creates the broker after it observes the spawned PTY root.
  const expires = performance.now() + 2200;
  while (performance.now() < expires) {
    if (await deliver(path, line)) return;
    await delay(50);
  }
}

try { await report(); }
catch (error) {
  // Claude must still open when the optional hook cannot identify its session.
  if (!(error instanceof SyntaxError)) console.warn("[terminal-hook] Observation unavailable", error instanceof Error ? error.name : "UnknownError");
}
