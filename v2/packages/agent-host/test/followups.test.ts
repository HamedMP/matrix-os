import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, expect, vi } from "vite-plus/test";
import { z } from "zod";
import { ChatCommand, Selection, SessionId } from "../src/chat.ts";
import { Orchestrator } from "../src/orchestration/Orchestrator.ts";
import type { ProviderAdapter } from "../src/provider/ProviderAdapter.ts";

test("stopped queues survive restart, reject stale edits and resume once in edited order", async () => {
  const root = await mkdtemp(join(import.meta.dirname, ".follow-"));
  const selection = Selection.parse({ harness: "codex", accountId: "acc_local", model: "model", effort: null });
  const messages: string[] = [];
  const adapter: ProviderAdapter = async (input) => {
    input.started("id");
    messages.push(input.text);
    if (input.text === "first")
      await new Promise((resolve) => input.signal.addEventListener("abort", resolve, { once: true }));
    return { status: "completed" };
  };
  await writeFile(join(root, "codex"), "", { mode: 0o700 });
  vi.stubEnv("PATH", root);
  let host = new Orchestrator(root, { codex: adapter });
  try {
    const { sessionId } = z
      .object({ sessionId: SessionId })
      .parse(
        host.dispatch(
          ChatCommand.parse({ method: "startChat", params: { computerId: "cmp_this", selection, text: "first" } }),
        ),
      );
    await vi.waitFor(() => expect(messages).toEqual(["first"]));
    const add = async (text: string) => {
      const clientRequestId = crypto.randomUUID();
      await host.followUp({ action: "add", clientRequestId, text, sessionId, selection, attachments: [] });
      return clientRequestId;
    };
    await add("two");
    const third = await add("three");
    await host.followUp({ action: "up", sessionId, id: third, revision: 2 });
    await expect(host.followUp({ action: "edit", sessionId, id: third, text: "lost", revision: 2 })).rejects.toThrow(
      "changed",
    );
    await host.followUp({ action: "edit", sessionId, id: third, text: "edited", revision: 3 });
    host.close();
    host = new Orchestrator(root, { codex: adapter });
    const queue = host.sink.session(sessionId).queue;
    expect(queue?.paused).toBeTruthy();
    expect(queue?.items.map((m) => m.text)).toEqual(["edited", "two"]);
    await host.followUp({ action: "resume", sessionId, revision: 5 });
    await vi.waitFor(() => expect(messages).toEqual(["first", "edited", "two"]));
    expect(host.sink.session(sessionId).queue?.items).toHaveLength(0);
  } finally {
    host.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
