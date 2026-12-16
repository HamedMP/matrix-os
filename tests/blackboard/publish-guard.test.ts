// Spec 2797 → Security → Auth matrix, Resource limits, Failure modes (T106).
// Faults caught: a publish that goes out without the host prompt's one-time
// token, or with a token spent, minted for another view or for an older
// revision; a takedown that leaves a page served; an 11th page, including two
// racing for the tenth slot; refresh more often than hourly, or a failing
// refresh that never pauses; taste-rule overrides surviving an import; and
// publishing routes without body limits, validation or owner checks.
import { afterEach, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { PUBLISH_LIMITS } from "@matrix-os/contracts/blackboard";
import { PublishTokens } from "../../packages/gateway/src/blackboard/publish.js";
import { createPublishHarness, OTHER, OWNER, publicMoney, type PublishHarness } from "./fixtures/publish-harness.js";

let h: PublishHarness;
afterEach(async () => h?.close());

async function trustIdOf(response: Response): Promise<string> {
  expect(response.status).toBe(202);
  return (await response.json() as { trustId: string }).trustId;
}

describe("the publish token", () => {
  it("is required, minted only by the owner's press, and spent once", async () => {
    h = await createPublishHarness();
    const id = await h.createView(OWNER);
    const forged = await h.request(OWNER, "POST", `/views/${id}/publish`, { visibility: "link", confirmToken: `pt_${"a".repeat(32)}` });
    expect(forged.status).toBe(403);
    const trustId = await trustIdOf(await h.request(OWNER, "POST", `/views/${id}/publish`, { visibility: "link" }));
    const denied = await h.trust.answer(OWNER, trustId, { kind: "publish", decision: "deny" });
    expect(denied).toBe("denied");
    expect(h.frames[OWNER]!.find((frame) => frame.type === "trust.resolved" && frame.id === trustId)).not.toHaveProperty("token");
    // Another owner's socket cannot answer it.
    const again = await trustIdOf(await h.request(OWNER, "POST", `/views/${id}/publish`, { visibility: "link" }));
    expect(await h.trust.answer(OTHER, again, { kind: "publish", decision: "approve" })).toBeNull();
    const { token } = await h.approve(OWNER, again, "publish");
    expect(token).toMatch(/^pt_[a-f0-9]{32}$/);
    expect((await h.request(OWNER, "POST", `/views/${id}/publish`, { visibility: "link", confirmToken: token })).status).toBe(201);
    expect((await h.request(OWNER, "POST", `/views/${id}/publish`, { visibility: "link", confirmToken: token })).status).toBe(403);
    expect(h.pages.publish).toHaveBeenCalledTimes(1);
  });

  it("is bound to the view, destination and revision the prompt showed", async () => {
    h = await createPublishHarness();
    const first = await h.createView(OWNER);
    const second = await h.createView(OWNER);
    const mint = async () => (await h.approve(OWNER, await trustIdOf(await h.request(OWNER, "POST", `/views/${first}/publish`, { visibility: "link" })), "publish")).token as string;
    expect((await h.request(OWNER, "POST", `/views/${second}/publish`, { visibility: "link", confirmToken: await mint() })).status).toBe(403);
    expect((await h.request(OWNER, "POST", `/views/${first}/publish`, { visibility: "gallery", confirmToken: await mint() })).status).toBe(403);
    const stale = await mint();
    await h.service.patchView(OWNER, first, { baseRevision: 1, mutationId: "edit", ops: [{ op: "replace", path: "/root/children/0/props/label", value: "Spent so far" }], summary: "Renamed", author: "owner" });
    expect((await h.request(OWNER, "POST", `/views/${first}/publish`, { visibility: "link", confirmToken: stale })).status).toBe(403);
    expect(await h.publish.list(OWNER)).toEqual([]);
  });

  it("expires after five minutes and keeps at most 256 open", () => {
    let now = 0;
    const tokens = new PublishTokens(() => now);
    const token = tokens.mint(OWNER, "k");
    now = PUBLISH_LIMITS.tokenTtlMs + 1;
    expect(tokens.consume(OWNER, "k", token)).toBe(false);
    for (let index = 0; index < 300; index += 1) tokens.mint(OWNER, `k${index}`);
    expect(tokens.size).toBe(256);
  });
});

describe("takedown and limits", () => {
  it("stops serving a page at once, tells the host, and finds nothing the second time", async () => {
    h = await createPublishHarness();
    const id = await h.createView(OWNER);
    const { id: pageId } = await (await h.publishThrough(OWNER, `/views/${id}/publish`, { visibility: "link" })).json() as { id: string };
    expect(await h.store.serve(pageId)).toContain("<main>");
    expect((await h.request(OTHER, "DELETE", `/publications/${pageId}`, {})).status).toBe(404);
    expect((await h.request(OWNER, "DELETE", `/publications/${pageId}`, "x".repeat(2_000))).status).toBe(413);
    expect((await h.request(OWNER, "DELETE", `/publications/${pageId}`, {})).status).toBe(200);
    expect(await h.store.serve(pageId)).toBeNull();
    expect(h.pages.remove).toHaveBeenCalledWith(pageId, expect.anything());
    expect(h.hosted.has(pageId)).toBe(false);
    expect((await h.request(OWNER, "DELETE", `/publications/${pageId}`, {})).status).toBe(404);
    expect((await h.request(OWNER, "DELETE", "/publications/not-an-id", {})).status).toBe(400);
  });

  it("keeps 10 pages per owner, and two publishes racing for the tenth get one page", async () => {
    h = await createPublishHarness();
    for (let index = 0; index < 9; index += 1) {
      const id = await h.createView(OWNER);
      expect((await h.publishThrough(OWNER, `/views/${id}/publish`, { visibility: "link" })).status).toBe(201);
    }
    const racers = [await h.createView(OWNER), await h.createView(OWNER)];
    const tokens = [];
    for (const id of racers) tokens.push((await h.approve(OWNER, await trustIdOf(await h.request(OWNER, "POST", `/views/${id}/publish`, { visibility: "link" })), "publish")).token);
    const statuses = await Promise.all(racers.map(async (id, index) => (await h.request(OWNER, "POST", `/views/${id}/publish`, { visibility: "link", confirmToken: tokens[index] })).status));
    expect(statuses.sort()).toEqual([201, 409]);
    expect((await h.publish.list(OWNER)).filter((entry) => entry.visibility === "link")).toHaveLength(10);
    // A republish of a live page updates it in place.
    expect((await h.publishThrough(OWNER, `/views/${racers[0]}/publish`, { visibility: "link" })).status).not.toBe(409);
  });

  it("refuses refresh more often than hourly, refreshes when due, and pauses after three failures", async () => {
    h = await createPublishHarness();
    const id = await h.createView(OWNER);
    expect((await h.request(OWNER, "POST", `/views/${id}/publish`, { visibility: "link", refreshMinutes: 30 })).status).toBe(400);
    const { id: pageId } = await (await h.publishThrough(OWNER, `/views/${id}/publish`, { visibility: "link", refreshMinutes: 60 })).json() as { id: string };
    expect(await h.publish.refreshDue()).toBe(0);
    const age = () => sql`UPDATE blackboard_publication SET refreshed_at = now() - interval '61 minutes'`.execute(h.repository.kysely);
    await age();
    expect(await h.publish.refreshDue()).toBe(1);
    h.pages.publish.mockRejectedValue(new Error("host down"));
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await age();
      await h.publish.refreshDue();
    }
    expect((await h.publish.list(OWNER))[0]).toMatchObject({ id: pageId, status: "paused" });
    expect(h.frames[OWNER]!.some((frame) => frame.type === "publication.paused" && frame.id === pageId)).toBe(true);
    expect(await h.store.serve(pageId)).toContain("<main>");
  });
});

describe("imports", () => {
  it("strip every taste-rule override, so a view that leaned on one is refused and others arrive without them", async () => {
    h = await createPublishHarness();
    const leaning = publicMoney();
    leaning.root.children![0]!.props!.label = "welcome to my money page";
    leaning.root.children![0]!.override = [{ rule: "copy", turnId: "turn_aaaaaaaaaaaa" }];
    const refused = await h.gallery.put({ publisherId: OWNER, name: "Leaning", package: { kind: "view", view: leaning as unknown as Record<string, unknown>, blocks: [] } });
    expect(await (await h.request(OTHER, "GET", `/gallery/${refused.id}`)).json()).toMatchObject({ code: "invalid", issues: [expect.objectContaining({ rule: "copy" })] });

    const harmless = publicMoney();
    harmless.root.override = [{ rule: "restraint", turnId: "turn_aaaaaaaaaaaa" }];
    const listed = await h.gallery.put({ publisherId: OWNER, name: "Money", package: { kind: "view", view: harmless as unknown as Record<string, unknown>, blocks: [] } });
    const trustId = await trustIdOf(await h.request(OTHER, "POST", `/gallery/${listed.id}/import`, {}));
    await h.approve(OTHER, trustId, "import");
    const [viewId] = (await h.repository.getOrCreateSpace(OTHER)).space.views;
    expect(JSON.stringify((await h.repository.getView(OTHER, viewId!)).view)).not.toContain("override");
  });
});

describe("routes", () => {
  it("validate params and bodies, limit body size, and keep other owners' views hidden", async () => {
    h = await createPublishHarness();
    const id = await h.createView(OWNER);
    expect((await h.request(OWNER, "POST", "/views/nope/publish", { visibility: "link" })).status).toBe(400);
    expect((await h.request(OWNER, "POST", `/views/${id}/publish`, { visibility: "link", includeData: true })).status).toBe(400);
    expect((await h.request(OWNER, "POST", `/views/${id}/publish`, "x".repeat(5_000))).status).toBe(413);
    expect((await h.request(OWNER, "POST", "/blocks/table/publish", { visibility: "gallery" })).status).toBe(400);
    expect((await h.request(OTHER, "POST", `/views/${id}/publish`, { visibility: "link" })).status).toBe(404);
    expect((await h.request("", "POST", `/views/${id}/publish`, { visibility: "link" })).status).toBe(401);
    expect((await h.request(OWNER, "POST", "/gallery/gal_000000000000000000000000/import", {})).status).toBe(404);
  });
});
