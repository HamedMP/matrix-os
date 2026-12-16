// Spec 2797 → Sharing and publishing, Security → Shared specs (T105).
// Faults caught: owner data (source results or view state) leaving in a
// gallery package; a matrix.page page that resolves or shows a source not
// marked public; a page published under a theme that fails contrast; an
// owner-made block shared without its source, or a view shared without the
// block it uses; an import that skips re-validation or installs before the
// importer has seen its risky scopes, apps and block powers.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OwnerBlockInfo } from "@matrix-os/contracts/blackboard";
import { createPublishHarness, DATA, OTHER, OWNER, publicMoney, type PublishHarness } from "./fixtures/publish-harness.js";
import { RADIAL_CLOCK_SOURCE, radialClockManifest } from "./fixtures/owner-block.js";

let h: PublishHarness;
afterEach(async () => h?.close());

async function listingOf(response: Response): Promise<string> {
  const { url } = await response.json() as { url: string };
  return url.split("/").pop()!;
}

describe("gallery publish", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "bb-publish-"));
  });
  afterEach(async () => rm(home, { recursive: true, force: true }));

  it("shares design and bindings with the owner-made blocks they use, and no owner data", async () => {
    await mkdir(join(home, "apps/block-radial-clock/src"), { recursive: true });
    await writeFile(join(home, "apps/block-radial-clock/src/Block.jsx"), RADIAL_CLOCK_SOURCE);
    const clock: OwnerBlockInfo = { type: "owner.radial-clock", appSlug: "block-radial-clock", revision: 1, manifest: radialClockManifest({ capabilities: ["proxyFetch"] }), origin: "owner", grants: ["proxyFetch"] };
    h = await createPublishHarness({ homePath: home, blocks: { list: async () => [clock], create: vi.fn() } });
    const view = publicMoney();
    view.state = { month: "2026-12", selected: "secret-row-id" };
    view.root.children!.push({ id: "n_clock", type: "owner.radial-clock", layout: { span: 12 } });
    const id = await h.createView(OWNER, view);

    const shared = await h.publishThrough(OWNER, `/views/${id}/publish`, { visibility: "gallery" });
    expect(shared.status).toBe(201);
    const listing = await h.gallery.get(await listingOf(shared));
    const json = JSON.stringify(listing!.package);
    expect(json).not.toContain("secret-row-id");
    expect(json).not.toContain("Private Clinic");
    expect(h.resolver.resolve).not.toHaveBeenCalled();
    expect(listing!.package).toMatchObject({ kind: "view", view: { sources: { spend: { op: "db.find" } } }, blocks: [{ manifest: { type: "owner.radial-clock" }, source: RADIAL_CLOCK_SOURCE }] });
    expect((listing!.package as { view: Record<string, unknown> }).view).not.toHaveProperty("state");
  });

  it("refuses to share a view whose owner-made block cannot be read", async () => {
    h = await createPublishHarness({ homePath: home, blocks: { list: async () => [], create: vi.fn() } });
    const view = publicMoney();
    view.root.children!.push({ id: "n_clock", type: "owner.radial-clock", layout: { span: 12 } });
    const id = await h.createView(OWNER, view);
    const response = await h.request(OWNER, "POST", `/views/${id}/publish`, { visibility: "gallery" });
    expect(response.status).toBe(400);
    expect(h.prompts(OWNER)).toHaveLength(0);
  });
});

describe("matrix.page publish", () => {
  it("resolves and shows only public sources, and lists them in the prompt before anything is sent", async () => {
    h = await createPublishHarness();
    const id = await h.createView(OWNER);
    const asked = await h.request(OWNER, "POST", `/views/${id}/publish`, { visibility: "link" });
    expect(asked.status).toBe(202);
    expect(h.prompts(OWNER)).toEqual([expect.objectContaining({ kind: "publish", destination: "page", sources: ["byCategory"], sample: [expect.stringContaining("Health")] })]);
    expect(h.pages.publish).not.toHaveBeenCalled();
    expect(await h.publish.list(OWNER)).toEqual([]);

    const { trustId } = await asked.json() as { trustId: string };
    const { token } = await h.approve(OWNER, trustId, "publish");
    const published = await h.request(OWNER, "POST", `/views/${id}/publish`, { visibility: "link", confirmToken: token });
    expect(published.status).toBe(201);
    const { id: pageId, url } = await published.json() as { id: string; url: string };
    expect(url).toBe(`https://matrix.page/b/${pageId}`);
    for (const call of h.resolver.resolve.mock.calls) expect(call[0].names).toEqual(["byCategory"]);
    const html = h.hosted.get(pageId)!;
    expect(html).toContain("Health");
    expect(html).not.toContain("Private Clinic");
    expect(html).not.toMatch(/<script/i);
    expect(await h.store.serve(pageId)).toBe(html);
  });

  it("refuses a page while the space's theme fails contrast, even with the owner's override", async () => {
    h = await createPublishHarness();
    const id = await h.createView(OWNER);
    const { revision } = await h.repository.getOrCreateSpace(OWNER);
    await h.service.patchSpace(OWNER, { baseRevision: revision, mutationId: "faint", patch: { theme: { preset: "paper", overrides: { accent: "#FAFAFA" }, override: [{ rule: "contrast" }] } } });
    const response = await h.request(OWNER, "POST", `/views/${id}/publish`, { visibility: "link" });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "contrast" });
    expect(h.prompts(OWNER)).toHaveLength(0);
  });

  it("answers 503 and opens no prompt where no matrix.page host is configured", async () => {
    h = await createPublishHarness({ pages: false });
    const id = await h.createView(OWNER);
    expect((await h.request(OWNER, "POST", `/views/${id}/publish`, { visibility: "link" })).status).toBe(503);
    expect(h.prompts(OWNER)).toHaveLength(0);
    expect(DATA.spend).toBeDefined();
  });
});

describe("gallery import", () => {
  it("re-validates a listing with the importer's validator and installs nothing when it fails", async () => {
    h = await createPublishHarness();
    const broken = publicMoney();
    broken.root.children![0]!.type = "chart.imaginary";
    const { id } = await h.gallery.put({ publisherId: OWNER, name: "Broken", package: { kind: "view", view: broken as unknown as Record<string, unknown>, blocks: [] } });
    const preview = await h.request(OTHER, "GET", `/gallery/${id}`);
    expect(preview.status).toBe(400);
    expect(await preview.json()).toMatchObject({ code: "invalid", issues: [expect.objectContaining({ rule: "unknown-type" })] });
    expect((await h.request(OTHER, "POST", `/gallery/${id}/import`, {})).status).toBe(400);
    expect(h.prompts(OTHER)).toHaveLength(0);
    expect((await h.repository.getOrCreateSpace(OTHER)).space.views).toEqual([]);
  });

  it("shows risky scopes, apps and block powers in the host prompt, and installs only on approve", async () => {
    const create = vi.fn(async () => ({ ok: true }));
    h = await createPublishHarness({ blocks: { list: async () => [], create } });
    const view = publicMoney();
    view.root.actions = { run: { op: "agents.start", input: { agent: "codex" } } };
    view.root.children!.push({ id: "n_clock", type: "owner.radial-clock", layout: { span: 12 } });
    const pkg = { kind: "view" as const, view: view as unknown as Record<string, unknown>, blocks: [{ manifest: radialClockManifest({ capabilities: ["proxyFetch"] }), source: RADIAL_CLOCK_SOURCE }] };
    const { id } = await h.gallery.put({ publisherId: OWNER, name: "Money", package: pkg });

    const asked = await h.request(OTHER, "POST", `/gallery/${id}/import`, {});
    expect(asked.status).toBe(202);
    expect(h.prompts(OTHER)).toEqual([expect.objectContaining({ kind: "import", name: "Money", risky: ["agents.run"], apps: ["money"], capabilities: ["proxyFetch"] })]);
    expect(create).not.toHaveBeenCalled();
    expect((await h.repository.getOrCreateSpace(OTHER)).space.views).toEqual([]);

    const { trustId } = await asked.json() as { trustId: string };
    expect((await h.approve(OTHER, trustId, "import")).outcome).toBe("approved");
    expect(create).toHaveBeenCalledWith(OTHER, expect.objectContaining({ source: RADIAL_CLOCK_SOURCE }), "gallery");
    const { space } = await h.repository.getOrCreateSpace(OTHER);
    expect(space.views).toHaveLength(1);
    expect(space.views[0]).not.toBe(view.id);
  });
});
