import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { BRAIN_PASSAGE_CHARS, BRAIN_PASSAGE_OVERLAP_CHARS, splitPassages } from "../../../packages/gateway/src/brain/indexer/vault-index.js";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);
const filler = (bytes: number) => "Plain filler sentence about nothing in particular.\n".repeat(Math.ceil(bytes / 51));

describe("Codex r2 P1-4: phrase search reaches every part of a long note", () => {
  let h: BrainHarness;
  beforeEach(async () => { h = await createBrainHarness({ watchVault: false }); });
  afterEach(async () => { await h.close(); });

  async function put(path: string, content: string, baseEtag: string | null = null): Promise<string> {
    const res = await h.request("/notes", { method: "PUT", body: json({ path, content, baseEtag }) });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()).etag;
  }
  const search = async (q: string) => (await h.request(`/search?q=${encodeURIComponent(q)}`)).json();
  const highlighted = (hit: { snippet: { text: string; highlights: Array<[number, number]> } }) =>
    hit.snippet.highlights.map(([start, end]) => hit.snippet.text.slice(start, end).toLowerCase());
  const passageCount = async (path: string) => Number((await sql<{ n: string }>`SELECT count(*) AS n FROM brain_item_passages p
    JOIN brain_items i ON i.id = p.item_id WHERE i.path = ${path}`.execute(h.db)).rows[0]!.n);

  it("finds a phrase at the end of a long note and shows that passage", async () => {
    await put("Inbox/Long.md", `# Long note\n${filler(300 * 1024)}They lit a signal flare at dusk.\n`);
    const result = await search("\"signal flare\"");
    expect(result.groups[0]?.total).toBe(1);
    const hit = result.groups[0].results[0];
    expect(hit.path).toBe("Inbox/Long.md");
    expect(hit.snippet.text).toContain("signal flare");
    expect(highlighted(hit)).toEqual(expect.arrayContaining(["signal", "flare"]));
  });

  it("finds a phrase whose words were already used hundreds of times earlier in the note", async () => {
    const early = "The signal lamp was checked. A flare gun was cleaned.\n".repeat(400);
    await put("Inbox/Repeats.md", `# Repeats\n${early}${filler(80 * 1024)}Then came one signal flare over the bay.\n${filler(10 * 1024)}`);
    const result = await search("\"signal flare\"");
    expect(result.groups[0]?.total).toBe(1);
    expect(result.groups[0].results[0].snippet.text).toContain("signal flare over the bay");
  });

  it("finds a phrase that straddles two passages", async () => {
    // Words of one fixed width put the first passage's cut exactly between the phrase's two words.
    const word = "lorem ";
    const before = word.repeat((BRAIN_PASSAGE_CHARS - 4) / word.length);
    expect(`${before}oak `).toHaveLength(BRAIN_PASSAGE_CHARS);
    await put("Inbox/Straddle.md", `${before}oak lighthouse ${word.repeat(20_000)}`);
    expect(await passageCount("Inbox/Straddle.md")).toBeGreaterThan(1);
    expect((await search("\"oak lighthouse\"")).groups[0]?.total).toBe(1);
  });

  it("still does not match a phrase whose words are far apart", async () => {
    await put("Inbox/Apart.md", `# Apart\nsignal at the start\n${filler(200 * 1024)}flare at the end\n`);
    expect((await search("\"signal flare\"")).groups).toEqual([]);
    // Both words are in the note, so the plain two-word query still finds it.
    expect((await search("signal flare")).groups[0]?.total).toBe(1);
  });

  it("keeps short notes on the single-vector path", async () => {
    await put("Inbox/Short.md", "# Short\nA signal flare in a short note.\n");
    expect(await passageCount("Inbox/Short.md")).toBe(0);
    const result = await search("\"signal flare\"");
    expect(result.groups[0]?.total).toBe(1);
    expect(result.groups[0].results[0].snippet.text).toContain("signal flare");
  });

  it("drops a note's passages when it shrinks or is removed", async () => {
    const etag = await put("Inbox/Shrinks.md", `# Shrinks\n${filler(120 * 1024)}signal flare\n`);
    expect(await passageCount("Inbox/Shrinks.md")).toBeGreaterThan(10);
    const next = await put("Inbox/Shrinks.md", "# Shrinks\nnow short\n", etag);
    expect(await passageCount("Inbox/Shrinks.md")).toBe(0);
    expect((await search("\"signal flare\"")).groups).toEqual([]);

    await put("Inbox/Shrinks.md", `# Shrinks\n${filler(120 * 1024)}signal flare\n`, next);
    expect(await passageCount("Inbox/Shrinks.md")).toBeGreaterThan(10);
    expect((await h.request("/notes?path=Inbox%2FShrinks.md", { method: "DELETE" })).status).toBeLessThan(300);
    expect(await passageCount("Inbox/Shrinks.md")).toBe(0);
    expect((await search("\"signal flare\"")).groups).toEqual([]);
  });
});

describe("Codex r2 P1-4: passages are bounded and overlap", () => {
  it("covers the whole text with overlapping pieces no longer than the passage size", () => {
    const text = filler(50_000);
    const passages = splitPassages(text);
    expect(passages.length).toBeGreaterThan(1);
    let covered = 0;
    for (const passage of passages) {
      expect(passage.text.length).toBeLessThanOrEqual(BRAIN_PASSAGE_CHARS);
      expect(text.slice(passage.start, passage.start + passage.text.length)).toBe(passage.text);
      // No gap, and each piece starts inside the one before it.
      expect(passage.start).toBeLessThanOrEqual(covered);
      if (passage.start > 0) expect(covered - passage.start).toBeGreaterThanOrEqual(BRAIN_PASSAGE_OVERLAP_CHARS / 2);
      covered = passage.start + passage.text.length;
    }
    expect(covered).toBe(text.length);
  });

  it("never cuts a surrogate pair and always moves forward on text without spaces", () => {
    const text = "😀".repeat(BRAIN_PASSAGE_CHARS);
    const passages = splitPassages(text);
    expect(passages.length).toBeGreaterThan(1);
    expect(passages.length).toBeLessThan(10);
    for (const passage of passages) expect(passage.text.isWellFormed()).toBe(true);
  });
});
