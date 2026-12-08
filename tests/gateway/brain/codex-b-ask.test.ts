import { afterEach, describe, expect, it, vi } from "vitest";
import { BrainAskResultSchema, BRAIN_ASK_MAX_SNIPPETS, BRAIN_ASK_PROMPT_MAX_CHARS, BRAIN_ASK_QUESTION_MAX } from "@matrix-os/contracts/brain";
import type { BrainAnswerPort } from "../../../packages/gateway/src/brain/ask/service.js";
import { serializeAskPrompt } from "../../../packages/gateway/src/brain/ask/prompt.js";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);

function stubAnswer(reply: (prompt: string) => string) {
  const prompts: string[] = [];
  const routes: unknown[] = [];
  const described = { available: true, label: "Stub route", allowsGoogleData: false, routeId: "stub:1" };
  const port: BrainAnswerPort = {
    describe: async () => described,
    complete: async (prompt, _signal, route) => { prompts.push(prompt); routes.push(route); return reply(prompt); },
  };
  return { port, prompts, routes, described };
}

describe("Codex review: Ask citations match what the model received and what the client gets (P1-9)", () => {
  let h: BrainHarness;
  afterEach(async () => { await h?.close(); });
  const ask = async (question: string) =>
    BrainAskResultSchema.parse(await (await h.request("/ask", { method: "POST", body: json({ question }) })).json());
  const seedWombats = async () => {
    for (let i = 0; i < BRAIN_ASK_MAX_SNIPPETS; i++) {
      await h.request("/notes", { method: "PUT", body: json({ path: `Inbox/W${i}.md`, content: `# ${"Long title ".repeat(12)}${i}\n${"wombat fact ".repeat(150)}`, baseEtag: null }) });
    }
  };
  const longQuestion = `wombat ${"x".repeat(BRAIN_ASK_QUESTION_MAX - 8)}`;

  it("reports the sources that fit in the prompt, in order", () => {
    const sources = Array.from({ length: BRAIN_ASK_MAX_SNIPPETS }, (_, i) => ({
      n: i + 1, itemId: String(i), type: "note" as const, title: "T".repeat(120), path: null, excerpt: "y".repeat(1200), occurredAt: new Date().toISOString(),
    }));
    const { prompt, sources: sent } = serializeAskPrompt(longQuestion, sources);
    expect(prompt.length).toBeLessThanOrEqual(BRAIN_ASK_PROMPT_MAX_CHARS);
    expect(sent.length).toBeLessThan(BRAIN_ASK_MAX_SNIPPETS);
    expect(sent.map((source) => source.n)).toEqual([...prompt.matchAll(/<source n="(\d+)"/g)].map((m) => Number(m[1])));
    // Each reported excerpt is the text the model received, including a shortened last one.
    for (const source of sent) expect(prompt).toContain(`">\n${source.excerpt}\n</source>`);
  });

  it("does not accept a citation of a source the prompt had no room for", async () => {
    const stub = stubAnswer(() => `Wombats are marsupials [${BRAIN_ASK_MAX_SNIPPETS}].`);
    h = await createBrainHarness({ answer: stub.port });
    await seedWombats();
    const result = await ask(longQuestion);
    const sent = stub.prompts[0]!.match(/<source n="/g)!.length;
    expect(sent).toBeLessThan(BRAIN_ASK_MAX_SNIPPETS);
    expect(result.status).toBe("ungrounded");
    expect(result.cited).toEqual([]);
    expect(result.sources.map((source) => source.n)).toEqual(Array.from({ length: sent }, (_, i) => i + 1));
  });

  it("checks citations on the answer text it returns, not on text it cuts off", async () => {
    const stub = stubAnswer(() => `${"a".repeat(8_100)} [1]`);
    h = await createBrainHarness({ answer: stub.port });
    await seedWombats();
    const cutOff = await ask("wombat");
    expect(cutOff).toMatchObject({ status: "ungrounded", answer: null, cited: [] });

    const split = stubAnswer(() => `See [1]. ${"a".repeat(7_989)} [2]`);
    await h.close();
    h = await createBrainHarness({ answer: split.port });
    await seedWombats();
    const result = await ask("wombat");
    expect(result.status).toBe("answered");
    expect(result.cited).toEqual([1]);
    expect(result.answer!.length).toBeLessThanOrEqual(8_000);
    // The cut never leaves half a marker behind.
    expect(result.answer).not.toMatch(/\[[\d,\s]*$/);
  });
});

describe("Codex review: Ask completes on the route it described (P0-2)", () => {
  let h: BrainHarness;
  afterEach(async () => { vi.restoreAllMocks(); vi.resetModules(); await h?.close(); });

  it("hands the described route back to completion", async () => {
    const stub = stubAnswer(() => "Passport expires in March [1].");
    h = await createBrainHarness({ answer: stub.port });
    await h.request("/notes", { method: "PUT", body: json({ path: "Areas/Travel.md", content: "# Travel\nMy passport expires in March 2027.", baseEtag: null }) });
    const result = BrainAskResultSchema.parse(await (await h.request("/ask", { method: "POST", body: json({ question: "passport" }) })).json());
    expect(result.status).toBe("answered");
    expect(stub.routes).toEqual([stub.described]);
  });
});

describe("Codex review: the kernel Ask adapter binds completion to the described route (P0-2)", () => {
  const selected = { id: "owner_anthropic_key" };
  const generateAppText = vi.fn(async () => ({ text: "from owner key" }));
  const generateApiAppText = vi.fn(async () => ({ text: "from matrix" }));
  const buildKernelCredentialLaunch = vi.fn(async (_home: string, _env: unknown, id: string) => ({ env: { USED: id } }));

  async function adapter() {
    vi.resetModules();
    vi.doMock("@matrix-os/kernel", () => ({ generateAppText }));
    vi.doMock("../../../packages/gateway/src/app-ai/api-completion.js", () => ({ generateApiAppText }));
    vi.doMock("../../../packages/gateway/src/kernel-credentials.js", () => ({
      buildKernelCredentialLaunch,
      resolveKernelCredentialSources: async () => ({
        selectedAccessSourceId: selected.id, matrixIncluded: { state: "ready" }, ownerApiKey: { state: "unverified" }, ownerProfile: { state: "ready" },
      }),
    }));
    const { createKernelBrainAnswer } = await import("../../../packages/gateway/src/brain/ask/kernel-answer.js");
    return createKernelBrainAnswer({ homePath: "/nonexistent" });
  }
  afterEach(() => {
    vi.doUnmock("@matrix-os/kernel");
    vi.doUnmock("../../../packages/gateway/src/app-ai/api-completion.js");
    vi.doUnmock("../../../packages/gateway/src/kernel-credentials.js");
    vi.resetModules();
    vi.clearAllMocks();
    selected.id = "owner_anthropic_key";
  });
  const signal = () => AbortSignal.timeout(5_000);

  it("completes on the described route", async () => {
    const port = await adapter();
    const route = await port.describe(signal());
    expect(route).toMatchObject({ available: true, label: "Your Anthropic key", routeId: "owner_anthropic_key:claude-sonnet-5" });
    expect(await port.complete("prompt", signal(), route)).toBe("from owner key");
    expect(buildKernelCredentialLaunch.mock.calls[0]![2]).toBe("owner_anthropic_key");
  });

  it("sends nothing when the selected route changed after it was described", async () => {
    const port = await adapter();
    const route = await port.describe(signal());
    selected.id = "matrix_included";
    await expect(port.complete("prompt with snippets", signal(), route)).rejects.toThrow();
    expect(generateAppText).not.toHaveBeenCalled();
    expect(generateApiAppText).not.toHaveBeenCalled();
  });

  it("sends nothing without a described route", async () => {
    const port = await adapter();
    await expect(port.complete("prompt with snippets", signal())).rejects.toThrow();
    expect(generateAppText).not.toHaveBeenCalled();
    expect(generateApiAppText).not.toHaveBeenCalled();
  });
});
