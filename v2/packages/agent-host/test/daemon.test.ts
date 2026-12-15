import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test } from "vite-plus/test";
import { ChatHostHello, SessionId, StreamItem } from "../src/chat.ts";

test("losing the desktop while waiting for approval preserves the worker and replays contiguous events", async () => {
  const home = mkdtempSync(join(import.meta.dirname, ".run-"));
  const computerId = "cmp_this";
  const entry = join(import.meta.dirname, "../src/main.ts");
  const env = { ...process.env, MATRIX_CORE_HOME: home, PATH: home };
  writeFileSync(
    join(home, "codex"),
    "#!" + process.execPath + "\n" + readFileSync(join(import.meta.dirname, "fake-codex.mjs"), "utf8"),
    { mode: 0o700 },
  );
  const daemon = spawn(process.execPath, [entry, "serve", computerId], { env, stdio: "ignore" });
  const exit = once(daemon, "exit");
  const clients = new Set<ReturnType<typeof spawn>>();
  const open = async () => {
    const child = spawn(process.execPath, [entry, "connect", computerId], { env });
    clients.add(child);
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const next = async () => {
      const line = await lines.next();
      if (line.done) throw new Error("Chat channel closed.");
      return JSON.parse(line.value);
    };
    expect(ChatHostHello.parse(await next()).computerId).toBe(computerId);
    return {
      send: (method: string, params: unknown) =>
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, id: method, params }) + "\n"),
      next,
      close: async () => {
        const done = once(child, "exit");
        child.kill("SIGKILL");
        await done;
        clients.delete(child);
      },
    };
  };
  try {
    while (!existsSync(join(home, "chat.sock")) && daemon.exitCode === null) await delay(20);
    const first = await open();
    const selection = { harness: "codex", model: "model", effort: "medium", accountId: "acc_local" };
    const start = { selection, computerId, text: "hello" };
    first.send("startChat", { ...start, computerId: "cmp_wrong" });
    expect((await first.next()).error.message).toBe("Wrong computer.");
    first.send("startChat", start);
    const started = (await first.next()).result;
    const sessionId = SessionId.parse(started.sessionId);
    first.send("subscribe", { sessionId });
    let cursor = 0;
    let requestId;
    while (!requestId) {
      const message = await first.next();
      if (message.method !== "stream") continue;
      const frame = StreamItem.parse(message.params.item);
      if ("seq" in frame) cursor = frame.seq;
      const approval =
        frame.kind === "snapshot"
          ? frame.items.find((item) => item.type === "approval")
          : frame.kind === "event" && frame.event.type === "item.updated"
            ? frame.event.item
            : null;
      if (approval?.type === "approval") requestId = approval.requestId;
    }
    first.send("followUp", { action: "steer", sessionId, turnId: started.turnId, text: "direction" });
    const confirm = async () => {
      for (;;) {
        const reply = await first.next();
        if (reply.id === "followUp") {
          expect(reply.result?.ok).toBe(true);
          return;
        }
      }
    };
    await confirm();
    const add = {
      action: "add",
      sessionId,
      selection,
      attachments: [],
      clientRequestId: crypto.randomUUID(),
      text: "second",
    };
    first.send("followUp", add);
    await confirm();
    first.send("followUp", add);
    await confirm();
    await first.close();
    const second = await open();
    second.send("answerRequest", { sessionId, requestId, decision: "approve" });
    expect((await second.next()).result.ok).toBe(true);
    await second.close();
    const third = await open();
    third.send("subscribe", { sessionId, afterSeq: cursor });
    const prompts: string[] = [];
    let completed = 0;
    let answer = "";
    for (;;) {
      const message = await third.next();
      if (message.method !== "stream") continue;
      const frame = StreamItem.parse(message.params.item);
      if (frame.kind === "synced") continue;
      expect(frame.seq).toBe(++cursor);
      if (frame.kind === "event" && frame.event.type === "item.updated" && frame.event.item.type === "user_message")
        prompts.push(frame.event.item.text);
      if ("chunk" in frame) answer += frame.chunk;
      if (frame.kind === "event" && frame.event.type === "turn.updated" && frame.event.turn.endedAt) {
        expect(frame.event.turn.status).toBe("completed");
        if (++completed === 2) break;
      }
    }
    expect(prompts).toEqual(["direction", "second"]);
    expect(answer).toBe("😀approvedsecond");
  } finally {
    for (const child of clients) child.kill();
    daemon.kill();
    await exit;
    rmSync(home, { force: true, recursive: true });
  }
}, 20000);
