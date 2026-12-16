// Spec 2797 → The change ladder, rung 4 (Fork); Owner-made blocks → "Forking
// a built-in"; Concurrency → changes across several views (T101). Faults
// caught: a fork that loses its link to the built-in it came from; a fork
// that does not start from the built-in's manifest; a switch that writes some
// views and not others, or more than one revision per view; an undo that
// leaves the fork in some views; a newer original that overwrites the
// owner's fork instead of offering a merge; a merge that drops the owner's
// own changes; "Reset to Matrix default" that leaves fork nodes behind; fork
// routes that skip validation at the boundary.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { KyselyPGlite } from "kysely-pglite";
import { BUILT_IN_MANIFESTS, type BlockManifest } from "@matrix-os/blocks/manifests";
import type { BlackboardView, ViewNode } from "@matrix-os/contracts/blackboard";
import { scaffoldOwnerBlock } from "../../packages/kernel/src/build-pipeline.js";
import { BlackboardRepository, BlackboardConflictError } from "../../packages/gateway/src/blackboard/repository.js";
import { BlackboardService } from "../../packages/gateway/src/blackboard/service.js";
import { BlackboardSubscriptionHub } from "../../packages/gateway/src/blackboard/subscriptions.js";
import { createBlockCatalog, viewValidator } from "../../packages/gateway/src/blackboard/validate.js";
import { OwnerBlockStore } from "../../packages/gateway/src/blackboard/owner-block-store.js";
import { OwnerBlocks, type OwnerBlockBuilder } from "../../packages/gateway/src/blackboard/owner-blocks.js";
import { BlockForks } from "../../packages/gateway/src/blackboard/forks.js";
import { ForkStore } from "../../packages/gateway/src/blackboard/fork-store.js";
import { createForkRoutes } from "../../packages/gateway/src/blackboard/fork-routes.js";
import { createHarness, OWNER as TURN_OWNER, PRINCIPAL, until } from "./gateway/compose-harness.js";
import { moneyView } from "./fixtures/money-view.js";

const OWNER = "user_a";
const tableManifest = BUILT_IN_MANIFESTS.find((manifest) => manifest.type === "table")!;
const OTHER = "user_b";
const FORK = "owner.table-mine";

/** Stands in for `vite build`: writes `dist/` and records what it built. */
function fakeBuilder(): OwnerBlockBuilder & { built: string[] } {
  const built: string[] = [];
  return {
    built,
    async build(appSlug, dir) {
      await mkdir(join(dir, "dist"), { recursive: true });
      await writeFile(join(dir, "dist", "index.html"), "<!doctype html><div id=root></div>");
      built.push(appSlug);
      return { ok: true };
    },
  };
}

/** The built-in catalog with `table` at another version: Matrix shipped an update. */
function catalogWithTable(version: number, changes: Partial<BlockManifest<unknown>> = {}) {
  return createBlockCatalog(BUILT_IN_MANIFESTS.map((manifest) => (manifest.type === "table" ? { ...manifest, ...changes, version } : manifest)));
}

function find(node: ViewNode, id: string): ViewNode | undefined {
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const hit = find(child, id);
    if (hit) return hit;
  }
  return undefined;
}

function headingView(): Omit<BlackboardView, "id"> {
  return { kind: "app", name: "Notes", sources: {}, root: { id: "n_root", type: "layout.stack", children: [{ id: "n_title", type: "text", props: { text: "Notes", variant: "title" } }] } } as Omit<BlackboardView, "id">;
}

async function setup(catalogVersion = 1) {
  const home = await mkdtemp(join(tmpdir(), "bb-forks-"));
  const pglite = await KyselyPGlite.create();
  const catalog = createBlockCatalog();
  const repository = new BlackboardRepository(pglite.dialect, { validate: viewValidator(catalog) });
  await repository.bootstrap();
  const hub = new BlackboardSubscriptionHub();
  const frames: Array<Record<string, any>> = [];
  hub.connect({ connectionId: "shell", ownerId: OWNER, send: (message) => frames.push(JSON.parse(message)) });
  const log = { warn: vi.fn() };
  const service = new BlackboardService({ repository, catalog, hub, log });
  const blockStore = new OwnerBlockStore(repository.kysely);
  await blockStore.bootstrap();
  const store = new ForkStore(repository.kysely);
  await store.bootstrap();
  const builder = fakeBuilder();
  const blocks = new OwnerBlocks({ homePath: home, store: blockStore, builder, scaffold: scaffoldOwnerBlock, log });
  const forksAt = (version: number, changes: Partial<BlockManifest<unknown>> = {}) =>
    new BlockForks({ service, catalog: catalogWithTable(version, changes), blocks, store, homePath: home, log });
  const forks = forksAt(catalogVersion);
  async function money(ownerId = OWNER) {
    const { id: _id, ...spec } = moneyView();
    return (await repository.createView(ownerId, { kind: "app", name: "Money", spec, createdBy: "owner" })).id;
  }
  async function typeOf(viewId: string, nodeId = "n_rows", ownerId = OWNER) {
    return find((await repository.getView(ownerId, viewId)).view.root, nodeId)?.type;
  }
  async function revisionOf(viewId: string, ownerId = OWNER) {
    return (await repository.getView(ownerId, viewId)).revision;
  }
  return {
    home, repository, service, hub, blocks, store, forks, forksAt, builder, frames, money, typeOf, revisionOf,
    async close() {
      await repository.destroy();
      await rm(home, { recursive: true, force: true });
    },
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;

let s: Setup;
beforeEach(async () => {
  s = await setup();
});
afterEach(async () => s.close());

describe("forking a built-in block", () => {
  it("keeps forkedFrom and starts from the built-in's manifest and a source seeded from it", async () => {
    const made = await s.forks.fork(OWNER, "table");
    expect(made).toMatchObject({ ok: true, type: FORK });

    const [block] = await s.blocks.list(OWNER);
    expect(block!.manifest.forkedFrom).toEqual({ type: "table", version: 1 });
    expect(block!.manifest).toMatchObject({
      type: FORK, category: "data", summary: tableManifest.summary, empty: tableManifest.empty,
      binds: { rows: "rows<any>" }, size: tableManifest.size, a11y: { role: "table" },
    });
    expect(Object.keys(block!.manifest.events)).toEqual(["rowSelect"]);
    expect((block!.manifest.props as { properties: Record<string, unknown> }).properties).toHaveProperty("columns");
    const source = await readFile(join(s.home, "apps", "block-table-mine", "src", "Block.jsx"), "utf8");
    expect(source).toContain('Fork of the built-in "table" block, version 1');
    expect(source).toMatch(/export default function Block\(/);

    expect(await s.forks.list(OWNER)).toEqual([{ type: FORK, name: "Your Table", forkedFrom: { type: "table", version: 1 }, latest: 1, offer: null }]);
  });

  it("answers the owner's existing fork instead of building a second one", async () => {
    await s.forks.fork(OWNER, "table");
    expect(await s.forks.fork(OWNER, "table")).toMatchObject({ ok: true, type: FORK, existing: true });
    expect(s.builder.built).toEqual(["block-table-mine"]);
  });

  it("refuses blocks that cannot be forked: unknown types, layouts that hold other blocks, owner-made blocks", async () => {
    for (const type of ["nope", "layout.grid", "owner.radial-clock"]) {
      expect(await s.forks.fork(OWNER, type)).toMatchObject({ ok: false, code: "not_forkable" });
    }
    expect(s.builder.built).toEqual([]);
  });

  it("lets a compose turn fork through blocks_create with forkedFrom, changing only what it sends", async () => {
    const harness = await createHarness({
      ownerBlocks: async (db) => {
        const blockStore = new OwnerBlockStore(db);
        await blockStore.bootstrap();
        const store = new ForkStore(db);
        await store.bootstrap();
        const blocks = new OwnerBlocks({ homePath: s.home, store: blockStore, builder: s.builder, scaffold: scaffoldOwnerBlock, log: { warn: vi.fn() } });
        const forks = new BlockForks({ service: s.service, catalog: createBlockCatalog(), blocks, store, homePath: s.home, log: { warn: vi.fn() } });
        return { list: (ownerId: string) => blocks.list(ownerId), create: (ownerId: string, input) => forks.createBlock(ownerId, input) };
      },
    });
    try {
      const { id } = await harness.createMoney();
      let made: unknown;
      let catalog: Array<Record<string, unknown>> = [];
      harness.setScript(async (tools) => {
        await tools.views_catalog!({});
        made = (await tools.blocks_create!({ manifest: { type: "owner.dense-table", summary: "A denser table with zebra rows" }, forkedFrom: { type: "table" } })).data;
        catalog = (await tools.views_catalog!({})).data.blocks;
      });
      const { turnId } = await harness.compose.start({ ownerId: TURN_OWNER, principal: PRINCIPAL, text: "Change how every table looks", model: "auto", context: { viewId: id } });
      await until(() => ["done", "failed"].includes(harness.compose.get(TURN_OWNER, turnId)?.status ?? ""));

      expect(made).toMatchObject({ ok: true, type: "owner.dense-table" });
      const manifest = JSON.parse(await readFile(join(s.home, "apps", "block-dense-table", "block.json"), "utf8"));
      expect(manifest).toMatchObject({ summary: "A denser table with zebra rows", forkedFrom: { type: "table", version: 1 }, binds: { rows: "rows<any>" }, empty: tableManifest.empty });
      expect(await readFile(join(s.home, "apps", "block-dense-table", "src", "Block.jsx"), "utf8")).toContain('Fork of the built-in "table" block');
      expect(catalog.find((block) => block.type === "owner.dense-table")).toMatchObject({ forkOf: "table" });
    } finally {
      await harness.close();
    }
  });

  it("refuses a rung-3 block without a full manifest and source", async () => {
    const result = await s.forks.createBlock(OWNER, { manifest: { type: "owner.half" } });
    expect(result).toMatchObject({ ok: false, code: "invalid" });
  });
});

describe("switching every use to the fork", () => {
  it("is one revision per view, in one change, and undo restores the built-in everywhere", async () => {
    const a = await s.money();
    const b = await s.money();
    const notes = (await s.repository.createView(OWNER, { ...headingView(), spec: headingView(), createdBy: "owner" })).id;
    const others = await s.money(OTHER);
    for (const viewId of [a, b]) s.hub.receive("shell", JSON.stringify({ type: "view.subscribe", viewId }));
    await s.forks.fork(OWNER, "table");

    const { changes } = await s.forks.use(OWNER, FORK, { mutationId: "m_use_everywhere" });
    expect(changes).toHaveLength(2);
    expect(changes).toEqual(expect.arrayContaining([{ viewId: a, revision: 2 }, { viewId: b, revision: 2 }]));
    expect([await s.typeOf(a), await s.typeOf(b)]).toEqual([FORK, FORK]);
    expect(await s.revisionOf(notes)).toBe(1);
    expect(await s.typeOf(others, "n_rows", OTHER)).toBe("table");
    const [latest] = await s.repository.listVersions(OWNER, a, { limit: 1 });
    expect(latest).toMatchObject({ revision: 2, summary: "Used your Table everywhere", author: "owner" });
    expect(s.frames.filter((frame) => frame.type === "view.patched").map((frame) => frame.viewId).sort()).toEqual([a, b].sort());

    // A retry with the same mutation id changes nothing more.
    expect((await s.forks.use(OWNER, FORK, { mutationId: "m_use_everywhere" })).changes).toEqual([]);

    const undone = await s.forks.undo(OWNER, { mutationId: "m_undo_use", changes });
    expect(undone.changes).toEqual(expect.arrayContaining([{ viewId: a, revision: 3 }, { viewId: b, revision: 3 }]));
    expect([await s.typeOf(a), await s.typeOf(b)]).toEqual(["table", "table"]);
  });

  it("switches only the selected nodes when the owner names them", async () => {
    const a = await s.money();
    const b = await s.money();
    await s.forks.fork(OWNER, "table");
    const { changes } = await s.forks.use(OWNER, FORK, { mutationId: "m_one", nodes: [{ viewId: a, nodeId: "n_rows" }] });
    expect(changes).toEqual([{ viewId: a, revision: 2 }]);
    expect([await s.typeOf(a), await s.typeOf(b)]).toEqual([FORK, "table"]);
  });

  it("rolls back every view when one moved on since the owner looked", async () => {
    const a = await s.money();
    const b = await s.money();
    await s.forks.fork(OWNER, "table");
    await expect(s.forks.use(OWNER, FORK, { mutationId: "m_stale", baseRevisions: { [a]: 1, [b]: 7 } })).rejects.toBeInstanceOf(BlackboardConflictError);
    expect([await s.typeOf(a), await s.typeOf(b)]).toEqual(["table", "table"]);
    expect([await s.revisionOf(a), await s.revisionOf(b)]).toEqual([1, 1]);
  });

  it("undoes all or nothing: an owner edit since the switch keeps every view as it is", async () => {
    const a = await s.money();
    const b = await s.money();
    await s.forks.fork(OWNER, "table");
    const { changes } = await s.forks.use(OWNER, FORK, { mutationId: "m_use" });
    await s.repository.patchView(OWNER, b, { baseRevision: 2, mutationId: "m_edit", ops: [{ op: "replace", path: "/name", value: "Spending" }], summary: "Renamed", author: "owner" });
    await expect(s.forks.undo(OWNER, { mutationId: "m_undo", changes })).rejects.toBeInstanceOf(BlackboardConflictError);
    expect([await s.typeOf(a), await s.typeOf(b)]).toEqual([FORK, FORK]);
  });

  it("refuses a switch to a fork that is not the owner's", async () => {
    await s.forks.fork(OWNER, "table");
    await s.money(OTHER);
    await expect(s.forks.use(OTHER, FORK, { mutationId: "m_steal" })).rejects.toThrow();
  });
});

describe("when Matrix updates the original", () => {
  it("offers a merge and never overwrites the fork; a merge keeps the owner's changes", async () => {
    await s.forks.fork(OWNER, "table");
    // The owner changes the fork (rung 1 to 3 on the fork): their own summary and source.
    const [mine] = await s.blocks.list(OWNER);
    const ownSource = "export default function Block() { return <p>Mine</p>; }\n";
    await s.blocks.create(OWNER, { manifest: { ...mine!.manifest, summary: "My dense table" }, source: ownSource });
    s.builder.built.length = 0;

    const updated = s.forksAt(2, { summary: "Rows with aligned columns, now sortable.", empty: "Nothing here yet" });
    expect(await updated.list(OWNER)).toEqual([expect.objectContaining({ type: FORK, forkedFrom: { type: "table", version: 1 }, latest: 2, offer: { from: 1, to: 2 } })]);
    // Offering is all it does: the fork is not rebuilt or changed.
    expect(s.builder.built).toEqual([]);
    const [still] = await s.blocks.list(OWNER);
    expect(still!.manifest).toMatchObject({ summary: "My dense table", empty: tableManifest.empty, forkedFrom: { version: 1 } });

    const merged = await updated.merge(OWNER, FORK);
    expect(merged).toMatchObject({ ok: true, conflicts: ["summary"] });
    const [after] = await s.blocks.list(OWNER);
    // The owner changed the summary, so theirs stays; they never touched `empty`, so Matrix's update lands.
    expect(after!.manifest).toMatchObject({ summary: "My dense table", empty: "Nothing here yet", forkedFrom: { type: "table", version: 2 } });
    expect(await readFile(join(s.home, "apps", "block-table-mine", "src", "Block.jsx"), "utf8")).toBe(ownSource);
    expect((await updated.list(OWNER))[0]!.offer).toBeNull();
  });

  it("lets the owner keep their version until Matrix ships a newer one", async () => {
    await s.forks.fork(OWNER, "table");
    const v2 = s.forksAt(2);
    expect(await v2.keep(OWNER, FORK, 2)).toBe(true);
    expect((await v2.list(OWNER))[0]).toMatchObject({ forkedFrom: { version: 1 }, latest: 2, offer: null });
    expect((await s.forksAt(3).list(OWNER))[0]!.offer).toEqual({ from: 1, to: 3 });
    expect(s.builder.built).toEqual(["block-table-mine"]);
  });
});

describe("Reset to Matrix default", () => {
  it("puts the built-in back in every view in one change and keeps the fork to use again", async () => {
    const a = await s.money();
    const b = await s.money();
    await s.forks.fork(OWNER, "table");
    await s.forks.use(OWNER, FORK, { mutationId: "m_use" });

    const { changes } = await s.forks.reset(OWNER, FORK, { mutationId: "m_reset" });
    expect(changes).toEqual(expect.arrayContaining([{ viewId: a, revision: 3 }, { viewId: b, revision: 3 }]));
    expect([await s.typeOf(a), await s.typeOf(b)]).toEqual(["table", "table"]);
    const [latest] = await s.repository.listVersions(OWNER, b, { limit: 1 });
    expect(latest!.summary).toBe("Reset Table to the Matrix default");
    expect((await s.forks.list(OWNER)).map((fork) => fork.type)).toEqual([FORK]);
  });
});

describe("fork routes", () => {
  function app() {
    const routes = createForkRoutes({ forks: s.forks, gate: { isEnabled: async () => true }, getUserId: (c) => c.req.header("x-owner") ?? "" });
    return new Hono().route("/api/blackboard", routes);
  }
  const post = (path: string, body: unknown, owner = OWNER) =>
    app().request(`/api/blackboard${path}`, { method: "POST", headers: { "content-type": "application/json", "x-owner": owner }, body: typeof body === "string" ? body : JSON.stringify(body) });

  it("forks, switches, undoes and resets through validated routes", async () => {
    const a = await s.money();
    expect(await (await post("/forks", { type: "table" })).json()).toMatchObject({ ok: true, type: FORK });
    const listed = await app().request("/api/blackboard/forks", { headers: { "x-owner": OWNER } });
    expect(await listed.json()).toMatchObject({ forks: [{ type: FORK }] });
    const used = await post("/forks/table-mine/use", { mutationId: "m_route_use" });
    const { changes } = await used.json() as { changes: Array<{ viewId: string; revision: number }> };
    expect(changes).toEqual([{ viewId: a, revision: 2 }]);
    expect((await post("/forks/undo", { mutationId: "m_route_undo", changes })).status).toBe(200);
    expect(await s.typeOf(a)).toBe("table");
    expect((await post("/forks/table-mine/reset", { mutationId: "m_route_reset" })).status).toBe(200);
  });

  it("refuses bad input at the boundary", async () => {
    expect((await post("/forks/Bad_Slug/use", { mutationId: "m_x" })).status).toBe(400);
    expect((await post("/forks/table-mine/use", { mutationId: "m x" })).status).toBe(400);
    expect((await post("/forks", { type: "table", extra: 1 })).status).toBe(400);
    expect((await post("/forks/undo", { mutationId: "m_x", changes: [{ viewId: "nope", revision: 1 }] })).status).toBe(400);
    expect((await post("/forks", "x".repeat(70_000))).status).toBe(413);
    expect((await post("/forks/ghost/use", { mutationId: "m_x" })).status).toBe(404);
    expect((await post("/forks", { type: "table" }, "")).status).toBe(401);
  });

  it("answers a refused fork with its fixed message, never a build log", async () => {
    const response = await post("/forks", { type: "layout.grid" });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: expect.stringMatching(/cannot be forked/), code: "not_forkable" });
  });
});
