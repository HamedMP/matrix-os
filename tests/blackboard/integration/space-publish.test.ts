// Spec 2797 → Testing → Integration (T108): publish a whole space to the
// gallery and import it into a second test owner with no data crossing.
// Runs in the unit lane: real routes, repository, stores and trust broker on
// PGlite, no external service. Faults caught: the publisher's data, view
// state or ids reaching the importer; links between the space's views left
// pointing at the publisher's views; the importer's home, theme or composer
// not taken from the space; a risky scope arriving already granted; and the
// publisher's own space changing because someone imported it.
import { afterEach, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { createPublishHarness, OTHER, OWNER, publicMoney, type PublishHarness } from "../fixtures/publish-harness.js";

let h: PublishHarness;
afterEach(async () => h?.close());

describe("publish a space, import it as another owner", () => {
  it("carries design and bindings only, into the importer's own space and data", async () => {
    h = await createPublishHarness();
    const money = await h.createView(OWNER);
    const home = publicMoney();
    home.kind = "os";
    home.name = "Home";
    home.state = { month: "2026-12", note: "owner-only state" };
    home.root.actions = { run: { op: "agents.start", input: { agent: "codex" } } };
    home.root.children![2]!.actions = { rowSelect: { op: "view.open", input: { view: money } } };
    const homeId = await h.createView(OWNER, home);
    const space = await h.repository.getOrCreateSpace(OWNER);
    await h.service.patchSpace(OWNER, {
      baseRevision: space.revision, mutationId: "look",
      patch: { home: homeId, theme: { preset: "ember", overrides: { density: "airy" } }, composer: { rest: "orb", voice: "tap", model: "auto" } },
    });
    const publisherBefore = JSON.stringify(await h.repository.getOrCreateSpace(OWNER));

    const shared = await h.publishThrough(OWNER, "/space/publish", { visibility: "gallery" });
    expect(shared.status).toBe(201);
    const listingId = ((await shared.json()) as { url: string }).url.split("/").pop()!;
    const stored = await sql<{ package: unknown }>`SELECT package FROM blackboard_gallery_listing WHERE id = ${listingId}`.execute(h.repository.kysely);
    const travelled = JSON.stringify(stored.rows[0]!.package);
    for (const secret of ["Private Clinic", "owner-only state", OWNER]) expect(travelled).not.toContain(secret);
    expect(h.resolver.resolve).not.toHaveBeenCalled();

    const preview = await (await h.request(OTHER, "GET", `/gallery/${listingId}`)).json();
    expect(preview).toMatchObject({ kind: "space", views: 2, review: { risky: ["agents.run"], apps: ["money"] } });
    const asked = await h.request(OTHER, "POST", `/gallery/${listingId}/import`, {});
    expect(asked.status).toBe(202);
    const { trustId } = await asked.json() as { trustId: string };
    expect((await h.approve(OTHER, trustId, "import")).outcome).toBe("approved");

    const imported = await h.repository.getOrCreateSpace(OTHER);
    expect(imported.space.views).toHaveLength(2);
    expect(imported.space.views).not.toContain(money);
    expect(imported.space.views).not.toContain(homeId);
    expect(imported.space.theme).toEqual({ preset: "ember", overrides: { density: "airy" } });
    expect(imported.space.composer.rest).toBe("orb");
    const importedHome = await h.repository.getView(OTHER, imported.space.home!);
    expect(importedHome.view.name).toBe("Home");
    expect(importedHome.view).not.toHaveProperty("state");
    const link = importedHome.view.root.children![2]!.actions!.rowSelect!.input!.view;
    expect(imported.space.views).toContain(link);

    // Nothing crossed: the importer holds no grants and no rows of the publisher, and the publisher is untouched.
    const grants = await sql<{ n: string }>`SELECT count(*)::text AS n FROM blackboard_view_grant WHERE owner_id = ${OTHER}`.execute(h.repository.kysely);
    expect(grants.rows[0]!.n).toBe("0");
    const rows = await sql<{ spec: unknown }>`SELECT spec FROM blackboard_view WHERE owner_id = ${OTHER}`.execute(h.repository.kysely);
    for (const secret of ["Private Clinic", "owner-only state"]) expect(JSON.stringify(rows.rows)).not.toContain(secret);
    expect(JSON.stringify(await h.repository.getOrCreateSpace(OWNER))).toBe(publisherBefore);
    expect(h.frames[OTHER]!.some((frame) => frame.type === "view.created")).toBe(true);
    expect(h.frames[OWNER]!.some((frame) => frame.type === "view.created" && imported.space.views.includes(frame.viewId))).toBe(false);
  });
});
