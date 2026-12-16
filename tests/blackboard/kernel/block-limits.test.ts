// Spec 2797 → Owner-made blocks, Resource limits (T085). Faults caught: two
// builds of one owner running at once; a build allowed past 120 s; a bundle
// over 2 MB entering the catalog; a 101st block; a failed build that changes
// the view or leaves a half-made block; a gallery import keeping its author's
// grants; a grant at a stale revision; the daily sweep deleting a block a view or a stored revision still
// names, following a link out of the home, or leaving stale staging behind.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lstat, mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { OWNER_BLOCK_LIMITS } from "@matrix-os/contracts/blackboard";
import { scaffoldOwnerBlock } from "../../../packages/kernel/src/build-pipeline.js";
import { OwnerBlockStore } from "../../../packages/gateway/src/blackboard/owner-block-store.js";
import { OwnerBlocks, type OwnerBlockBuilder, type OwnerBlockBuildOutcome } from "../../../packages/gateway/src/blackboard/owner-blocks.js";
import { createHarness, OWNER, OTHER, PRINCIPAL, until, type Harness } from "../gateway/compose-harness.js";
import { RADIAL_CLOCK_SOURCE, radialClockManifest } from "../fixtures/owner-block.js";

const DAY = 24 * 60 * 60_000;
const input = (slug = "radial-clock", overrides = {}) => ({ manifest: radialClockManifest({ type: `owner.${slug}`, ...overrides }), source: RADIAL_CLOCK_SOURCE });

function writeDist(bytes = 100): OwnerBlockBuilder["build"] {
  return async (_slug, dir) => {
    await mkdir(join(dir, "dist"), { recursive: true });
    await writeFile(join(dir, "dist", "index.js"), "x".repeat(bytes));
    return { ok: true };
  };
}

const exists = (path: string) => lstat(path).then(() => true, () => false);

describe("owner-made block limits and sweep", () => {
  let home: string;
  let harness: Harness;
  let store: OwnerBlockStore;
  let builder: { build: ReturnType<typeof vi.fn<OwnerBlockBuilder["build"]>> };
  let blocks: OwnerBlocks;
  let now = Date.now();

  function makeBlocks(limits: Partial<typeof OWNER_BLOCK_LIMITS> = {}) {
    return new OwnerBlocks({ homePath: home, store, builder, scaffold: scaffoldOwnerBlock, log: { warn: vi.fn() }, now: () => now, limits });
  }

  beforeEach(async () => {
    now = Date.now();
    home = await mkdtemp(join(tmpdir(), "bb-limits-"));
    builder = { build: vi.fn(writeDist()) };
    harness = await createHarness({
      ownerBlocks: async (db) => {
        store = new OwnerBlockStore(db);
        await store.bootstrap();
        blocks = makeBlocks();
        return blocks;
      },
    });
  });

  afterEach(async () => {
    await harness.close();
    await rm(home, { recursive: true, force: true });
  });

  it("runs one build per owner at a time; another owner is not held up", async () => {
    let release!: (outcome: OwnerBlockBuildOutcome) => void;
    builder.build.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const first = blocks.create(OWNER, input("first"));
    await until(() => builder.build.mock.calls.length === 1);
    expect(await blocks.create(OWNER, input("second"))).toMatchObject({ ok: false, code: "busy" });
    expect(await blocks.create(OTHER, input("theirs"))).toMatchObject({ ok: true });
    await mkdir(join(builder.build.mock.calls[0]![1], "dist"), { recursive: true });
    release({ ok: true });
    expect(await first).toMatchObject({ ok: true, type: "owner.first" });
    expect(await blocks.create(OWNER, input("second"))).toMatchObject({ ok: true });
  });

  it("gives every build 120 seconds and reports a build past its deadline as timed out", async () => {
    expect(OWNER_BLOCK_LIMITS.buildTimeoutMs).toBe(120_000);
    await blocks.create(OWNER, input());
    expect(builder.build.mock.calls[0]![2]).toMatchObject({ timeoutMs: 120_000, deadlineAt: now + 120_000 });

    const quick = makeBlocks({ buildTimeoutMs: 20 });
    builder.build.mockImplementationOnce(() => new Promise(() => undefined));
    expect(await quick.create(OWNER, input("slow"))).toMatchObject({ ok: false, code: "timeout" });
    expect(await exists(join(home, "apps", "block-slow"))).toBe(false);
    expect((await blocks.list(OWNER)).map((block) => block.type)).toEqual(["owner.radial-clock"]);
  });

  it("refuses a bundle over 2 MB and keeps it out of the catalog", async () => {
    expect(OWNER_BLOCK_LIMITS.bundleBytes).toBe(2 * 1024 * 1024);
    builder.build.mockImplementationOnce(writeDist(2 * 1024 * 1024 + 1));
    expect(await blocks.create(OWNER, input())).toMatchObject({ ok: false, code: "too_large" });
    expect(await blocks.list(OWNER)).toEqual([]);
    expect(await exists(join(home, "apps", "block-radial-clock"))).toBe(false);
  });

  it("allows 100 blocks per owner, refuses the 101st, and still rebuilds an existing one", async () => {
    for (let index = 0; index < OWNER_BLOCK_LIMITS.perOwner; index += 1) {
      await store.record(OWNER, { manifest: radialClockManifest({ type: `owner.b${index}` }), origin: "owner", bytes: 1 });
    }
    expect(await blocks.create(OWNER, input("one-more"))).toMatchObject({ ok: false, code: "limit" });
    expect(builder.build).not.toHaveBeenCalled();
    await mkdir(join(home, "apps", "block-b0"), { recursive: true });
    expect(await blocks.create(OWNER, input("b0"))).toMatchObject({ ok: true, revision: 2 });
    expect(await store.count(OWNER)).toBe(100);
  });

  it("never takes over another owner's block or an app that is not a block", async () => {
    expect(await blocks.create(OTHER, input())).toMatchObject({ ok: true });
    expect(await blocks.create(OWNER, input())).toMatchObject({ ok: false, code: "slug_taken" });
    await mkdir(join(home, "apps", "block-notes"), { recursive: true });
    expect(await blocks.create(OWNER, input("notes"))).toMatchObject({ ok: false, code: "slug_taken" });
  });

  it("leaves the view unchanged and no block behind when a build fails", async () => {
    builder.build.mockResolvedValue({ ok: false, code: "build_failed", detail: "Unexpected token" });
    const { id } = await harness.createMoney();
    harness.setScript(async (tools) => {
      await tools.views_catalog!({});
      await tools.blocks_create!(input());
      return "The block could not be made.";
    });
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "A radial clock", model: "auto", context: { viewId: id } });
    await until(() => ["done", "failed"].includes(harness.compose.get(OWNER, turnId)?.status ?? ""));
    expect((await harness.repository.getView(OWNER, id)).revision).toBe(1);
    expect(await blocks.list(OWNER)).toEqual([]);
    expect(await exists(join(home, "apps", "block-radial-clock"))).toBe(false);
    await until(async () => (await readdir(join(home, "system", "blackboard", "builds"))).length === 0);
  });

  it("starts a gallery import with no grants, whatever its manifest asks for", async () => {
    expect(await blocks.create(OWNER, input("imported", { capabilities: ["db", "proxyFetch"] }), "gallery")).toMatchObject({ ok: true });
    const [imported] = await blocks.list(OWNER);
    expect(imported).toMatchObject({ origin: "gallery", grants: [] });
    expect(await blocks.grant(OWNER, "owner.imported", 2, ["db"])).toBe(false);
    expect(await blocks.grant(OWNER, "owner.imported", 1, ["db"])).toBe(true);
    expect((await blocks.list(OWNER))[0]!.grants).toEqual(["db"]);
  });

  describe("daily sweep", () => {
    async function age(slug: string, days: number) {
      const at = new Date(now - days * DAY);
      await sql`UPDATE blackboard_owner_block SET built_at = ${at}, last_used_at = ${at} WHERE slug = ${slug}`.execute(harness.repository.kysely);
    }

    it("removes unreferenced blocks unused for 30 days and keeps any a view or a revision names", async () => {
      for (const slug of ["gone", "in-view", "in-version", "recent"]) expect(await blocks.create(OWNER, input(slug))).toMatchObject({ ok: true });
      const { id } = await harness.createMoney();
      await harness.repository.patchView(OWNER, id, { baseRevision: 1, mutationId: "m_add", author: "owner", summary: "Add", ops: [
        { op: "add", path: "/root/children/-", value: { id: "n_v", type: "owner.in-view", layout: { span: 12 } } },
      ] });
      await harness.repository.patchView(OWNER, id, { baseRevision: 2, mutationId: "m_old", author: "owner", summary: "Old", ops: [
        { op: "add", path: "/root/children/-", value: { id: "n_old", type: "owner.in-version", layout: { span: 12 } } },
      ] });
      await harness.repository.patchView(OWNER, id, { baseRevision: 3, mutationId: "m_drop", author: "owner", summary: "Drop", ops: [
        { op: "remove", path: "/root/children/4" },
      ] });
      for (const slug of ["gone", "in-view", "in-version"]) await age(slug, 31);
      await age("recent", 29);

      expect(await blocks.sweep()).toBe(1);
      expect((await blocks.list(OWNER)).map((block) => block.type).sort()).toEqual(["owner.in-version", "owner.in-view", "owner.recent"]);
      expect(await exists(join(home, "apps", "block-gone"))).toBe(false);
      expect(await exists(join(home, "apps", "block-in-view"))).toBe(true);
    });

    it("unlinks a link where a bundle was, without touching what it points at", async () => {
      expect(await blocks.create(OWNER, input("linked"))).toMatchObject({ ok: true });
      const outside = await mkdtemp(join(tmpdir(), "bb-outside-"));
      await writeFile(join(outside, "keep.txt"), "keep");
      const bundle = join(home, "apps", "block-linked");
      await rm(bundle, { recursive: true });
      await symlink(outside, bundle);
      await age("linked", 31);
      expect(await blocks.sweep()).toBe(1);
      expect(await exists(bundle)).toBe(false);
      expect(await exists(join(outside, "keep.txt"))).toBe(true);
      await rm(outside, { recursive: true, force: true });
    });

    it("removes staging left older than an hour, and links there without following them", async () => {
      const builds = join(home, "system", "blackboard", "builds");
      await mkdir(join(builds, "block-old-abc"), { recursive: true });
      await mkdir(join(builds, "block-new-def"), { recursive: true });
      const past = new Date(now - 2 * 60 * 60_000);
      await utimes(join(builds, "block-old-abc"), past, past);
      const outside = await mkdtemp(join(tmpdir(), "bb-outside-"));
      await symlink(outside, join(builds, "block-link"));
      await blocks.sweep();
      expect((await readdir(builds)).sort()).toEqual(["block-new-def"]);
      expect(await exists(outside)).toBe(true);
      await rm(outside, { recursive: true, force: true });
    });
  });
});
