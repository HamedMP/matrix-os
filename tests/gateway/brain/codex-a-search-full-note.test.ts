import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);
const filler = (bytes: number) => "Plain filler sentence about nothing in particular.\n".repeat(Math.ceil(bytes / 51));

describe("Codex P1-11: search covers the whole supported note", () => {
  let h: BrainHarness;
  beforeEach(async () => { h = await createBrainHarness({ watchVault: false }); });
  afterEach(async () => { await h.close(); });

  async function put(path: string, content: string) {
    const res = await h.request("/notes", { method: "PUT", body: json({ path, content, baseEtag: null }) });
    expect(res.status, await res.clone().text()).toBe(200);
  }
  const search = async (q: string) => (await h.request(`/search?q=${encodeURIComponent(q)}`)).json();
  const highlighted = (hit: { snippet: { text: string; highlights: Array<[number, number]> } }) =>
    hit.snippet.highlights.map(([start, end]) => hit.snippet.text.slice(start, end).toLowerCase());

  it("finds a word past the first 64 KiB and shows the matching passage", async () => {
    await put("Inbox/Long.md", `# Long note\n${filler(300 * 1024)}The quokka sanctuary opens in spring.\n${filler(100 * 1024)}`);
    const result = await search("quokka");
    expect(result.groups[0]?.total).toBe(1);
    const hit = result.groups[0].results[0];
    expect(hit.path).toBe("Inbox/Long.md");
    expect(hit.snippet.text).toContain("quokka");
    expect(highlighted(hit)).toContain("quokka");
  });

  it("builds the snippet around a match past the first 20,000 characters", async () => {
    await put("Inbox/Mid.md", `# Mid note\n${filler(30_000)}An axolotl lives in the lake.\n`);
    const hit = (await search("axolotl")).groups[0].results[0];
    expect(hit.snippet.text).toContain("axolotl");
    expect(highlighted(hit)).toContain("axolotl");
  });

  it("follows the stemmed form of the query to the matching passage", async () => {
    await put("Inbox/Stem.md", `# Stem note\n${filler(40_000)}Three wombats were burrowing nearby.\n`);
    const hit = (await search("wombat burrow")).groups[0].results[0];
    expect(highlighted(hit)).toEqual(expect.arrayContaining(["wombats"]));
  });

  it("keeps a note searchable when its full text is too large for one search vector", async () => {
    // ~1 MiB of distinct words overflows a tsvector; the index falls back to a shorter prefix.
    const words: string[] = [];
    for (let i = 0; words.length * 7 < 1024 * 1024 - 200; i += 1) words.push(`w${i.toString(36).padStart(5, "0")}`);
    const content = `# Dense note\nnarwhal first\n${words.join(" ")}`;
    await put("Inbox/Dense.md", content);
    const row = await h.db.selectFrom("brain_items").select(["search_text", "body"]).where("path", "=", "Inbox/Dense.md").executeTakeFirstOrThrow();
    expect(Buffer.byteLength(row.body)).toBeLessThanOrEqual(65_536);
    expect(Buffer.byteLength(row.search_text ?? "")).toBeLessThan(Buffer.byteLength(content));
    expect((await search("Dense")).groups[0]?.total).toBe(1);
    expect((await search("narwhal")).groups[0]?.total).toBe(1);
  }, 60_000);
});
