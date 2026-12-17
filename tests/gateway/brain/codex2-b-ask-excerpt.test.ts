import { afterEach, describe, expect, it } from "vitest";
import { BRAIN_ASK_SNIPPET_MAX_CHARS } from "@matrix-os/contracts/brain";
import { excerptFor } from "../../../packages/gateway/src/brain/ask/service.js";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);

describe("Codex round 2: Ask sends the passage that matched (P1-3)", () => {
  let h: BrainHarness;
  afterEach(async () => { await h?.close(); });

  it("excerpts a long note around a term that sits past the 64 KiB preview", async () => {
    h = await createBrainHarness();
    const content = `# Field log\nWhat is the plan for the week.\n${"lorem ipsum dolor ".repeat(6_000)}\nThe zebracode is 4471.\n`;
    expect(Buffer.byteLength(content)).toBeGreaterThan(100_000);
    await h.request("/notes", { method: "PUT", body: json({ path: "Inbox/Log.md", content, baseEtag: null }) });
    const res = await h.request("/ask/sources", { method: "POST", body: json({ question: "What is the zebracode?" }) });
    const { sources } = (await res.json()) as { sources: Array<{ path: string; excerpt: string }> };
    expect(sources.map((source) => source.path)).toEqual(["Inbox/Log.md"]);
    expect(sources[0]!.excerpt).toContain("The zebracode is 4471.");
    expect(sources[0]!.excerpt.length).toBeLessThanOrEqual(BRAIN_ASK_SNIPPET_MAX_CHARS);
  });

  it("prefers the window holding the most question words over the first common word", () => {
    const text = `What is the plan.\n${"filler words here ".repeat(400)}\nThe zebracode is 4471.\n${"more filler ".repeat(400)}`;
    const excerpt = excerptFor(text, "What is the zebracode?");
    expect(excerpt).toContain("The zebracode is 4471.");
    expect(excerpt.length).toBeLessThanOrEqual(BRAIN_ASK_SNIPPET_MAX_CHARS);
  });

  it("finds a passage that matched through a different word form", () => {
    const text = `${"filler words here ".repeat(400)}\nShe was running the relay.\n${"more filler ".repeat(400)}`;
    expect(excerptFor(text, "who runs relays")).toContain("running the relay");
  });
});
