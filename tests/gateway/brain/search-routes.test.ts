import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);

describe("Brain search and backlinks", () => {
  let h: BrainHarness;
  beforeEach(async () => { h = await createBrainHarness(); });
  afterEach(async () => { await h.close(); });

  async function put(path: string, content: string, baseEtag: string | null = null) {
    const res = await h.request("/notes", { method: "PUT", body: json({ path, content, baseEtag }) });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as { etag: string };
  }
  const search = async (q: string) => (await h.request(`/search?q=${encodeURIComponent(q)}`)).json();

  it("makes an API edit searchable immediately, with true counts and highlighted snippets", async () => {
    await put("Projects/Passport.md", "# Passport renewal\nRenew the passport before the Lisbon trip.");
    await put("Inbox/Other.md", "Nothing relevant here.");
    const result = await search("passport");
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].total).toBe(1);
    const hit = result.groups[0].results[0];
    expect(hit).toMatchObject({ type: "note", title: "Passport renewal", path: "Projects/Passport.md", source: { computerName: "Test Mac" } });
    expect(hit.snippet.highlights.length).toBeGreaterThan(0);
    const [start, end] = hit.snippet.highlights[0];
    expect(hit.snippet.text.slice(start, end).toLowerCase()).toBe("passport");
    // Searched count equals the live items actually searched: 2 notes + 2 templates.
    expect(result.searched).toEqual({ note: 4, app: 0 });
    expect(result.unavailable.map((entry: { type: string }) => entry.type)).toEqual(["chat", "file"]);
  });

  it("treats tsquery and SQL metacharacters as plain text and bounds the query", async () => {
    await put("Inbox/Q.md", "Rock & roll isn't dead: it's here | there!");
    for (const q of ["'", "&", "|", "!", ":*", "rock & roll", "isn't", "here | there", "'); DROP TABLE brain_items; --"]) {
      const res = await h.request(`/search?q=${encodeURIComponent(q)}`);
      expect(res.status, q).toBe(200);
    }
    expect((await search("rock & roll")).groups[0]?.total).toBe(1);
    expect((await h.request(`/search?q=${"a".repeat(501)}`)).status).toBe(400);
    expect((await h.request("/search?q=")).status).toBe(400);
  });

  it("drops a deleted note from results at once", async () => {
    await put("Inbox/Gone.md", "ephemeral zebra");
    expect((await search("zebra")).groups[0].total).toBe(1);
    await h.request("/notes?path=Inbox%2FGone.md", { method: "DELETE" });
    expect((await search("zebra")).groups).toEqual([]);
  });

  it("lists linked and unlinked mentions and links all mentions in a note in one write", async () => {
    await put("Projects/Pricing.md", "# Pricing\nTiers.");
    await put("Inbox/A.md", "See [[Pricing]] today.");
    const b = await put("Inbox/B.md", "Pricing is hard. Ask about pricing.");
    const backlinks = await (await h.request("/notes/backlinks?path=Projects%2FPricing.md")).json();
    expect(backlinks.linked.map((entry: { path: string }) => entry.path)).toEqual(["Inbox/A.md"]);
    expect(backlinks.unlinked).toEqual([expect.objectContaining({ path: "Inbox/B.md", mentions: 2 })]);
    const linked = await h.request("/notes/link-mentions", { method: "POST", body: json({ sourcePath: "Inbox/B.md", targetPath: "Projects/Pricing.md", baseEtag: b.etag }) });
    expect(await linked.json()).toMatchObject({ linked: 2 });
    expect(await readFile(join(h.home, "brain/Inbox/B.md"), "utf8")).toBe("[[Pricing]] is hard. Ask about [[Pricing|pricing]].");
    const after = await (await h.request("/notes/backlinks?path=Projects%2FPricing.md")).json();
    expect(after.linked.map((entry: { path: string }) => entry.path).sort()).toEqual(["Inbox/A.md", "Inbox/B.md"]);
    expect(after.unlinked).toEqual([]);
    const stale = await h.request("/notes/link-mentions", { method: "POST", body: json({ sourcePath: "Inbox/B.md", targetPath: "Projects/Pricing.md", baseEtag: b.etag }) });
    expect(stale.status).toBe(409);
  });

  it("rewrites inbound links when a note is renamed, and reports counts", async () => {
    const target = await put("Projects/Old.md", "# Old");
    await put("Inbox/A.md", "[[Old]] and [[Old|alias]]");
    await put("Inbox/B.md", "[[Old#h]]");
    const res = await h.request("/notes/move", { method: "POST", body: json({ from: "Projects/Old.md", to: "Areas/New.md", baseEtag: target.etag }) });
    expect(await res.json()).toMatchObject({ rewrittenNotes: 2, rewrittenLinks: 3, skippedNotes: [] });
    expect(await readFile(join(h.home, "brain/Inbox/A.md"), "utf8")).toBe("[[New]] and [[New|alias]]");
    expect(await readFile(join(h.home, "brain/Areas/New.md"), "utf8")).toBe("# Old");
    expect((await h.request("/notes?path=Projects%2FOld.md")).status).toBe(404);
    expect((await search("Old")).groups[0].results.map((r: { path: string }) => r.path)).toContain("Areas/New.md");
  });

  it("indexes an out-of-band edit through the real watcher within 2 s", async () => {
    await put("Inbox/Seed.md", "seed");
    await writeFile(join(h.home, "brain/Inbox/External.md"), "written by the terminal: quokka");
    const deadline = Date.now() + 2_000;
    let total = 0;
    while (Date.now() < deadline && total === 0) {
      total = (await search("quokka")).groups[0]?.total ?? 0;
      if (total === 0) await new Promise((done) => setTimeout(done, 100));
    }
    expect(total).toBe(1);
  });
});
