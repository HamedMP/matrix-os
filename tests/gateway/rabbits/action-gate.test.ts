import { sql } from "kysely";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRabbitActionPolicy, createRabbitPauseReader, matchesPathGlob } from "../../../packages/gateway/src/rabbits/action-policy.js";
import { createRabbitActionGate, rabbitActionsFor } from "../../../packages/gateway/src/rabbits/action-gate.js";
import { BotBrokerActionError } from "../../../packages/gateway/src/bots/broker-actions.js";
import { createRabbitHarness, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

const push = { capability: "github.developer", toolCallId: "call_1", args: { action: "push", path: "repo", expectedHead: "a".repeat(40) } } as never;
const commit = { capability: "github.developer", toolCallId: "call_2", args: { action: "commit", path: "repo", expectedHead: "a".repeat(40), files: ["a.ts"], message: "m" } } as never;
const write = (relPath: string) => ({ capability: "artifact.write", toolCallId: "call_3", args: { relPath, content: "x", mimeType: "text/plain", replace: { baseRevision: 1 } } }) as never;
const bot = (botId: string) => ({ ownerId: OWNER, botId, runId: "run_1" }) as never;

describe("edit_path globs", () => {
  it.each([
    ["src/**", "src/a/b.ts", true], ["src/**", "src", false], ["**/*.md", "docs/x.md", true], ["**/*.md", "x.md", true],
    ["src/*.ts", "src/a.ts", true], ["src/*.ts", "src/a/b.ts", false], ["{docs,specs}/**", "specs/x/y.md", true], ["a.b", "axb", false],
  ])("%s matches %s: %s", (glob, path, expected) => {
    expect(matchesPathGlob(glob, path)).toBe(expected);
  });

  it("a literal path matches only itself", () => {
    fc.assert(fc.property(fc.stringMatching(/^[a-z0-9_.-]{1,12}(\/[a-z0-9_.-]{1,12}){0,3}$/), fc.stringMatching(/^[a-z0-9_./-]{1,40}$/), (glob, path) => {
      expect(matchesPathGlob(glob, path)).toBe(glob === path);
    }));
  });
});

describe("rabbit action gate (FR-16 enforcement)", () => {
  it("maps tool calls onto rabbit action classes", () => {
    expect(rabbitActionsFor(push)).toEqual(["push_code"]);
    expect(rabbitActionsFor(commit)).toEqual([]);
    expect(rabbitActionsFor(write("notes/a.md"))).toEqual(["edit_path:notes/a.md"]);
    // A send checks every class the owner can name for it, so a send_message deny is never skipped.
    const slackSend = { capability: "integration.call", toolCallId: "call_4", args: { service: "slack", action: "send_message", connectionId: "c", params: {} } } as never;
    expect(rabbitActionsFor(slackSend)).toEqual(["send_message", "message_external"]);
    const linearComment = { capability: "integration.call", toolCallId: "call_5", args: { service: "linear", action: "comment_issue", connectionId: "c", params: {} } } as never;
    expect(rabbitActionsFor(linearComment)).toEqual(["send_message", "message_external"]);
  });

  it("refuses before any effect when the rabbit's rule is deny, and lets ask/allow through to the normal approval", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    expect((await harness.request("/api/rabbits")).status).toBe(200);
    await sql`UPDATE rabbit_profiles SET autonomy = 'act_report',
      action_overrides = ${JSON.stringify({ push_code: { rule: "deny" }, "edit_path:secrets/**": { rule: "deny" }, "edit_path:secrets/public/**": { rule: "allow" } })}::jsonb
      WHERE rabbit_id = ${pixel.id}`.execute(harness.db);
    const gate = createRabbitActionGate(createRabbitActionPolicy(harness.db), { enabled: async () => true });
    await expect(gate.assert(bot(pixel.id), push)).rejects.toEqual(new BotBrokerActionError("denied"));
    await expect(gate.assert(bot(pixel.id), write("secrets/public/key.txt"))).rejects.toEqual(new BotBrokerActionError("denied"));
    await expect(gate.assert(bot(pixel.id), write("notes/today.md"))).resolves.toBeUndefined();
    await expect(gate.assert(bot(pixel.id), commit)).resolves.toBeUndefined();
    // An unknown bot (no profile yet) falls back to ask_all: never a refusal from the gate, never an allow-skip.
    await expect(gate.assert(bot("bot_unknownunknown01"), push)).resolves.toBeUndefined();
  });

  it("does nothing when rabbits are off or the run is a managed chat", async () => {
    const check = vi.fn(async () => "deny" as const);
    const gate = createRabbitActionGate({ check }, { enabled: async () => false });
    await gate.assert(bot("bot_aaaaaaaaaaaaaaaa"), push);
    const on = createRabbitActionGate({ check }, { enabled: async () => true });
    await on.assert({ ownerId: OWNER, chatId: "chat_1", runId: "run_1", kind: "managed_chat" } as never, push);
    expect(check).not.toHaveBeenCalled();
  });

  it("treats a computer with no rabbit ledger yet as having no deny rules", async () => {
    const missing = Object.assign(new Error("relation does not exist"), { code: "42P01" });
    const gate = createRabbitActionGate({ check: vi.fn(async () => { throw missing; }) }, { enabled: async () => true });
    await expect(gate.assert(bot("bot_aaaaaaaaaaaaaaaa"), push)).resolves.toBeUndefined();
  });

  it("reads pause from the profile, and counts an unreadable pause as paused", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 2);
    const profile = await (await harness.request(`/api/rabbits/${pixel.id}/profile`)).json() as { profile: { revision: number } };
    const gate = createRabbitActionGate(createRabbitActionPolicy(harness.db), { enabled: async () => true, paused: createRabbitPauseReader(harness.db) });
    expect(await gate.isPaused(bot(pixel.id))).toBe(false);
    const paused = await harness.request(`/api/rabbits/${pixel.id}/pause`, { method: "POST", body: JSON.stringify({ baseRevision: profile.profile.revision }), headers: { "content-type": "application/json" } });
    expect(paused.status).toBe(200);
    expect(await gate.isPaused(bot(pixel.id))).toBe(true);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const broken = createRabbitActionGate({ check: vi.fn() }, { enabled: async () => true, paused: async () => { throw new Error("connection lost"); } });
    expect(await broken.isPaused(bot(pixel.id))).toBe(true);
  });
});
