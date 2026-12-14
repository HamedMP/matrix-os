import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { StreamItem } from "../src/chat.ts";

const harness = process.argv[2];
const model = process.argv[3];
const home = mkdtempSync(resolve(import.meta.dirname, ".smoke-"));
const child = spawn(process.execPath, [resolve(import.meta.dirname, "../src/main.ts")], {
  cwd: home,
  env: { ...process.env, MATRIX_CORE_HOME: home },
  stdio: ["pipe", "pipe", "inherit"],
});
const timeout = setTimeout(() => child.kill(), 100000);
child.once("exit", () => {
  clearTimeout(timeout);
  rmSync(home, { recursive: true, force: true });
});
const send = (id: number, method: string, params: unknown) =>
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
send(1, "startChat", {
  computerId: "cmp_local",
  selection: { harness, model, effort: harness === "codex" ? "low" : null, accountId: "acc_local" },
  text: "reply with the word ok",
});
process.exitCode = 1;
let answer = "";
for await (const line of createInterface({ input: child.stdout })) {
  const frame = JSON.parse(line);
  if (frame.error) {
    console.error(frame.error);
    child.stdin.end();
    break;
  }
  if (frame.id === 1) send(2, "subscribe", { sessionId: frame.result.sessionId });
  if (frame.method !== "stream") continue;
  const item = StreamItem.parse(frame.params.item);
  if (item.kind === "text-delta") answer += item.chunk;
  const turn =
    item.kind === "snapshot"
      ? item.turns.at(-1)
      : item.kind === "event" && item.event.type === "turn.updated"
        ? item.event.turn
        : null;
  if (turn) console.error(harness, model, turn.status, turn.failure?.class ?? "");
  if (turn?.endedAt) {
    console.error("ok response", answer.trim().toLowerCase() === "ok", "length", answer.length);
    if (turn.status === "completed" && answer.trim().toLowerCase() === "ok") process.exitCode = 0;
    child.stdin.end();
    break;
  }
}
