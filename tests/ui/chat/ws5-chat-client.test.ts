import { afterEach, beforeEach, expect, it } from "vitest";
import { createWs5ChatClient } from "../../../packages/ui/src/chat/ws5-chat-client.js";
import { createWs5TestApp } from "../../gateway/ws5/ws5-test-app.js";

let harness: Awaited<ReturnType<typeof createWs5TestApp>>;
beforeEach(async () => { harness = await createWs5TestApp(); });
afterEach(async () => { await harness?.destroy(); });

// Fault: chats.create sends a shape the real POST /api/chats rejects, or a prompt is sent instead of prefilled.
it("creates a chat through the real route and returns the prompt as a prefill only", async () => {
  const client = createWs5ChatClient(harness.request);
  const created = await client.startTask({ prompt: "Fix the failing tests in matrix-os", seedSkill: "debug" });
  expect(created.record.chat.title).toBe("Fix the failing tests in matrix-os");
  expect(created.prefill).toBe("/debug Fix the failing tests in matrix-os");
  expect(created.record.chat.messageCount ?? 0).toBe(0);
  const retried = await client.create({ intent: "build-app" }, "req_same_create");
  const again = await client.create({ intent: "build-app" }, "req_same_create");
  expect(again.record.chat.id).toBe(retried.record.chat.id);
  expect(retried.record.chat.title).toBe("Build an app");
});

// Fault: WS-14's resolveDefaultMatrixChat and WS-3's ensureMaster diverge or duplicate.
it("resolves the default Matrix chat to the global master chat, idempotently", async () => {
  const client = createWs5ChatClient(harness.request);
  const [a, b] = await Promise.all([client.resolveDefaultMatrixChat(), client.ensureMaster("global")]);
  expect(a.record.chat.id).toBe(b.record.chat.id);
  expect((await client.listMasters()).map((m) => m.scope)).toEqual(["global"]);
});

it("validates input before any request is sent", async () => {
  let calls = 0;
  const client = createWs5ChatClient(async () => { calls++; return {}; });
  await expect(client.ensureMaster("nowhere" as never)).rejects.toThrow();
  await expect(client.create({ seedSkill: "Bad Skill" })).rejects.toThrow();
  expect(calls).toBe(0);
});

// Fault: startWithContext silently drops the caller's context, folder or computer.
it("keeps context in the prefill and returns the folder and computer as the routing target", async () => {
  const client = createWs5ChatClient(harness.request);
  const created = await client.startWithContext({ prompt: "Explain this", context: { file: "src/app.ts", line: 42 }, cwd: "/home/matrix/home/projects/app", computerId: "mac_studio" });
  expect(created.prefill).toBe("Explain this\n\nContext: file=src/app.ts · line=42");
  expect(created.target).toEqual({ cwd: "/home/matrix/home/projects/app", computerId: "mac_studio" });
  expect((await client.startTask({ prompt: "x" })).target).toEqual({});
});
