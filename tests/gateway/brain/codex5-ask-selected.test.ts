import { expect, it, vi } from "vitest";
import { BRAIN_ASK_MAX_SNIPPETS, BrainAskResultSchema } from "@matrix-os/contracts/brain";
import { createBrainHarness } from "./brain-test-support.js";

it("reserves the first source for the live selected note when only its neighbours match", async () => {
  const complete = vi.fn(async (_prompt: string) => "See the itinerary [1].");
  const h = await createBrainHarness({ watchVault: false, answer: {
    describe: async () => ({ available: true, label: "Test", allowsGoogleData: false }), complete,
  } });
  try {
    const vault = h.brain.runtime!.vault;
    const path = "Projects/Trip.md";
    const neighbours = Array.from({ length: BRAIN_ASK_MAX_SNIPPETS }, (_, i) => `Stop${i}`);
    await vault.write({ path, baseEtag: null, content: `Our itinerary. ${neighbours.map(n => `[[${n}]]`).join(" ")}` });
    for (const n of neighbours) await vault.write({ path: `Inbox/${n}.md`, baseEtag: null,
      content: n === "Stop0" ? "The station has a timetable." : "The station is nearby." });
    const ask = async (question: string) => BrainAskResultSchema.parse(await (await h.request("/ask", { method: "POST",
      body: JSON.stringify({ question, scope: { kind: "note", path } }) })).json());
    const onlyMatch = await ask("timetable");
    expect(onlyMatch.sources.map(source => source.path)).toEqual([path, "Inbox/Stop0.md"]);
    const result = await ask("station");
    expect(result.status).toBe("answered");
    expect(result.sources).toHaveLength(BRAIN_ASK_MAX_SNIPPETS);
    expect(result.sources[0]).toMatchObject({ n: 1, path, excerpt: expect.stringContaining("Our itinerary") });
    expect(result.sources.slice(1).every(source => source.excerpt.includes("station"))).toBe(true);
    expect(complete.mock.calls[0]![0]).toContain("Our itinerary");
  } finally { await h.close(); }
});
