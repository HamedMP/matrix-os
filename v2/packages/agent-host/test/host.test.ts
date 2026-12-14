import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, expect, afterEach } from "vite-plus/test";
import { z } from "zod";
import { SessionId, TurnId, StreamItem, StartChat, ChatCommand, Selection, Approval } from "../src/chat.ts";

const selection = Selection.parse({ harness: "codex", model: "model", effort: "medium", accountId: "acc_local" });
const start = { selection, computerId: "cmp_local", text: "please echo", clientRequestId: "once" };
const refs = z.object({ sessionId: SessionId, turnId: TurnId });

test("chat commands round-trip and reject malformed IDs and prompts", () => {
  const command = ChatCommand.parse({ method: "startChat", params: start });
  expect(ChatCommand.parse(JSON.parse(JSON.stringify(command)))).toEqual(command);
  for (const extra of [
    { computerId: "prj_no" },
    { text: " " },
    { text: "a".repeat(128001) },
    { selection: { ...selection, model: "--version" } },
  ]) {
    expect(StartChat.safeParse({ ...start, ...extra }).success).toBe(false);
  }
  expect(StreamItem.safeParse({ kind: "text-delta", seq: 1, itemId: "trn_wrong", offset: 0, chunk: "x" }).success).toBe(
    false,
  );
});

function launch(home: string) {
  const child = spawn(process.execPath, [join(import.meta.dirname, "../src/main.ts")], {
    env: { ...process.env, MATRIX_CORE_HOME: home, PATH: home },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exit = once(child, "exit");
  const frames = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => {
    const line = await frames.next();
    if (line.done) throw new Error("Host closed");
    const frame = JSON.parse(line.value);
    if (frame.error) throw new Error(frame.error.message);
    return frame;
  };
  const send = (method: string, params: unknown) =>
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, id: method, params }) + "\n");
  async function until<T>(match: (frame: StreamItem) => T | undefined): Promise<T> {
    const frame = await next();
    if (frame.method === "stream") {
      const item = StreamItem.parse(frame.params.item);
      expect(StreamItem.parse(JSON.parse(JSON.stringify(item)))).toEqual(item);
      const value = match(item);
      if (value !== undefined) return value;
    }
    return until(match);
  }
  async function close(crash = false) {
    if (crash) child.kill("SIGKILL");
    else child.stdin.end();
    await exit;
  }
  return { send, next, until, close };
}

let active: ReturnType<typeof launch> | undefined;
let dir: string | undefined;
afterEach(async () => {
  if (active) await active.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
  active = undefined;
  dir = undefined;
});

async function startSession(text = start.text, bin = "codex") {
  const home = mkdtempSync(join(import.meta.dirname, ".chat-"));
  dir = home;
  const fixture = readFileSync(join(import.meta.dirname, "fake-" + bin + ".mjs"), "utf8");
  writeFileSync(join(home, bin), `#!${process.execPath}\n${fixture}`, { mode: 0o700 });
  const host = launch(home);
  active = host;
  host.send("startChat", {
    ...start,
    text,
    selection: bin === "claude" ? { ...selection, harness: "claude-code" } : selection,
  });
  const ids = refs.parse((await host.next()).result);
  host.send("subscribe", { sessionId: ids.sessionId });
  return { host, home, ids };
}

function waiting(item: StreamItem) {
  if (item.kind === "snapshot") {
    const pending = item.items.find((i) => i.type === "approval" && i.state === "pending");
    if (pending) return { seq: item.seq, approval: Approval.parse(pending) };
  }
  if (item.kind === "event" && item.event.type === "item.updated" && item.event.item.type === "approval") {
    return { seq: item.seq, approval: item.event.item };
  }
}
function terminal(item: StreamItem) {
  if (item.kind === "snapshot" && item.turns.at(-1)?.endedAt) return item.turns.at(-1);
  if (item.kind === "event" && item.event.type === "turn.updated" && item.event.turn.endedAt) return item.event.turn;
}

test.each(["approve", "deny"])(
  "routes %s once and resumes deltas after process restart",
  async (decision) => {
    const { host, home, ids } = await startSession();
    const { seq, approval } = await host.until(waiting);
    expect(approval.command).toBe("echo hello");
    const params = { sessionId: ids.sessionId, requestId: approval.requestId, decision, clientRequestId: "answer" };
    host.send("answerRequest", params);
    expect((await host.until(terminal)).status).toBe("completed");
    await host.close();
    const second = launch(home);
    active = second;
    second.send("startChat", start);
    expect((await second.next()).result).toEqual(ids);
    second.send("answerRequest", params);
    expect((await second.next()).result).toEqual({ ok: true });
    second.send("subscribe", { sessionId: ids.sessionId, afterSeq: seq });
    const replay: StreamItem[] = [];
    await second.until((item) => {
      if (item.kind === "synced") return true;
      replay.push(item);
    });
    const word = decision === "approve" ? "approved" : "denied";
    expect(replay.filter((item) => item.kind === "text-delta")).toMatchObject([
      { offset: 0, chunk: "😀" },
      { offset: 2, chunk: word },
    ]);
    expect(replay.map((item) => ("seq" in item ? item.seq : null))).toEqual(replay.map((_, i) => seq + i + 1));
    second.send("subscribe", { sessionId: ids.sessionId, afterSeq: 999999 });
    const snapshot = await second.until((item) => (item.kind === "snapshot" ? item : undefined));
    expect(snapshot.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ state: word }),
        expect.objectContaining({ text: "😀" + word }),
      ]),
    );
    second.send("sendMessage", { sessionId: ids.sessionId, text: "continued" });
    expect((await second.until(terminal)).status).toBe("completed");
  },
  12000,
);

test.each(["stop", "crash"])(
  "%s settles tools and approvals and preserves retry",
  async (mode) => {
    const { host, home, ids } = await startSession();
    await host.until(waiting);
    if (mode === "stop") {
      host.send("stopTurn", ids);
      expect((await host.until(terminal)).status).toBe("interrupted");
    }
    await host.close(mode === "crash");
    const next = launch(home);
    active = next;
    next.send("subscribe", { sessionId: ids.sessionId });
    const snapshot = await next.until((item) => (item.kind === "snapshot" ? item : undefined));
    expect(snapshot.turns[0]?.status).toBe("interrupted");
    expect(snapshot.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ state: "cancelled" }),
        expect.objectContaining({ status: "cancelled" }),
      ]),
    );
    next.send("retryTurn", ids);
    expect(await next.until(terminal)).toMatchObject({
      status: "completed",
      id: expect.not.stringMatching(ids.turnId),
    });
  },
  12000,
);

test("reports quota failures with their reset time", async () => {
  const { host } = await startSession("limit");
  expect((await host.until(terminal)).failure).toMatchObject({
    class: "usage_limit",
    resetAt: new Date(1900000000000).toISOString(),
  });
});

test("Claude SDK approval and per-block snapshots preserve streamed reasoning and text once", async () => {
  const { host, ids } = await startSession("ask", "claude");
  const { approval } = await host.until(waiting);
  host.send("answerRequest", { sessionId: ids.sessionId, requestId: approval.requestId, decision: "deny" });
  expect(await host.until(terminal)).toMatchObject({ status: "completed", usage: { inputTokens: 3, outputTokens: 2 } });
  host.send("subscribe", { sessionId: ids.sessionId });
  const snapshot = await host.until((item) => (item.kind === "snapshot" ? item : undefined));
  expect(snapshot.items.filter((i) => i.type === "assistant_message").map((i) => i.text)).toEqual(["before", "deny"]);
  expect(snapshot.items.filter((i) => i.type === "reasoning").map((i) => i.text)).toEqual(["thinking"]);
}, 8000);

test("immediate retry waits for the stopped turn to release the native thread", async () => {
  const { host, ids } = await startSession();
  await host.until(waiting);
  host.send("stopTurn", ids);
  host.send("retryTurn", ids);
  expect((await host.until(terminal)).status).toBe("interrupted");
  expect((await host.until(terminal)).status).toBe("completed");
});
