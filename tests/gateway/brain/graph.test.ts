import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { BrainGraphSchema } from "@matrix-os/contracts/brain";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);

describe("Brain graph", () => {
  let h: BrainHarness;
  beforeEach(async () => { h = await createBrainHarness(); });
  afterEach(async () => { await h.close(); });
  const put = (path: string, content: string) => h.request("/notes", { method: "PUT", body: json({ path, content, baseEtag: null }) });
  const graph = async (query = "") => BrainGraphSchema.parse(await (await h.request(`/graph${query}`)).json());

  it("returns resolved link edges, typed nodes, counts and orphans", async () => {
    await put("Projects/Launch.md", "# Launch\n[[Sara Kim]] and [[Pricing]] and [[Missing]]");
    await put("People/Sara Kim.md", "# Sara Kim");
    await put("Areas/Pricing.md", "# Pricing\nback to [[Launch]]");
    await put("Daily/2026-12-08.md", "# 2026-12-08\nnothing linked");
    const result = await graph();
    const byPath = new Map(result.nodes.map((node) => [node.path, node]));
    expect(byPath.get("People/Sara Kim.md")?.type).toBe("person");
    expect(byPath.get("Daily/2026-12-08.md")?.type).toBe("daily");
    expect(byPath.get("Projects/Launch.md")?.linkCount).toBe(2);
    expect(result.edges).toHaveLength(3);
    expect(byPath.get("Projects/Launch.md")?.type).toBe("project");
    expect(result.typeCounts).toEqual({ note: 3, person: 1, project: 1, daily: 1 }); // + two templates
    expect(result.hiddenCount).toBe(0);
    expect(result.linksTruncated).toBe(false);
    const noOrphans = await graph("?orphans=false");
    expect(noOrphans.nodes.map((node) => node.path).sort()).toEqual(["Areas/Pricing.md", "People/Sara Kim.md", "Projects/Launch.md"]);
    const people = await graph("?types=person");
    expect(people.nodes.map((node) => node.path)).toEqual(["People/Sara Kim.md"]);
  });

  it("links to every note sharing a name, like backlinks, so none looks orphaned", async () => {
    await put("Work/Plan.md", "# Plan");
    await put("Home/Plan.md", "# Plan");
    await put("Inbox/Index.md", "# Index\nsee [[Plan]]");
    const result = await graph("?orphans=false");
    expect(result.nodes.map((node) => node.path).sort()).toEqual(["Home/Plan.md", "Inbox/Index.md", "Work/Plan.md"]);
    expect(result.edges).toHaveLength(2);
  });

  it("limits depth around a focus note and validates the query", async () => {
    await put("A.md", "[[B]]");
    await put("B.md", "[[C]]");
    await put("C.md", "[[D]]");
    await put("D.md", "end");
    const one = await graph("?focus=A.md&depth=1");
    expect(one.nodes.map((node) => node.path)).toEqual(["A.md", "B.md"]);
    expect(one.focus).toBe("A.md");
    const three = await graph("?focus=A.md&depth=3");
    expect(three.nodes.map((node) => node.path).sort()).toEqual(["A.md", "B.md", "C.md", "D.md"]);
    expect((await h.request("/graph?depth=4")).status).toBe(400);
    expect((await h.request("/graph?types=mail")).status).toBe(400);
    expect((await h.request("/graph?focus=Nope.md")).status).toBe(404);
  });

  it("caps at 2,000 nodes, best connected first, and reports the hidden count", async () => {
    await put("Hub.md", "# Hub");
    const source = await h.db.selectFrom("brain_sources").select("id").executeTakeFirstOrThrow();
    await sql`INSERT INTO brain_items (source_id, scope_id, external_id, kind, title, body, path, occurred_at, content_hash)
      SELECT ${source.id}, 'user_owner', 'Bulk/n' || g || '.md', 'note', 'n' || g, '', 'Bulk/n' || g || '.md', now(), 'h'
      FROM generate_series(1, 2100) g`.execute(h.db);
    const hub = await h.db.selectFrom("brain_items").select("id").where("path", "=", "Bulk/n1.md").executeTakeFirstOrThrow();
    await sql`INSERT INTO brain_links (from_item_id, kind, to_target) VALUES (${hub.id}, 'wikilink', 'hub')`.execute(h.db);
    const result = await graph();
    expect(result.nodes).toHaveLength(2000);
    expect(result.hiddenCount).toBe(2100 + 1 + 2 - 2000); // bulk + Hub + two templates
    expect(result.nodes.slice(0, 2).map((node) => node.path).sort()).toEqual(["Bulk/n1.md", "Hub.md"]);
  }, 30_000);
});
