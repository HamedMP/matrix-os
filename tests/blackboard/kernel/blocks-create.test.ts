// Spec 2797 → Owner-made blocks, C5 (T082). A compose turn climbs to rung 3:
// it reads the catalog, makes a block through the app build pipeline, and
// uses it as `owner.<slug>`. Faults caught: a block made without looking at
// the catalog first; a scaffold the app build pipeline refuses; `block.json`
// missing from the bundle; a new block absent from the catalog the kernel
// plans with; a view node naming an owner-made block that was never built;
// a block's declared scopes left out of the view's scope list.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scaffoldOwnerBlock } from "../../../packages/kernel/src/build-pipeline.js";
import { blackboardToolDefinitions, type BlackboardToolDeps } from "../../../packages/kernel/src/tools/blackboard.js";
import { parseManifest } from "../../../packages/gateway/src/app-runtime/manifest-schema.js";
import { OwnerBlockStore } from "../../../packages/gateway/src/blackboard/owner-block-store.js";
import { OwnerBlocks, type OwnerBlockBuilder } from "../../../packages/gateway/src/blackboard/owner-blocks.js";
import { requiredViewScopes } from "../../../packages/gateway/src/blackboard/ops/scopes.js";
import { createHarness, OWNER, PRINCIPAL, until, type Harness } from "../gateway/compose-harness.js";
import { RADIAL_CLOCK_SOURCE, radialClockManifest } from "../fixtures/owner-block.js";
import { moneyView } from "../fixtures/money-view.js";

/** Stands in for `vite build`: checks the scaffold with the app pipeline's own manifest parser, then writes `dist/`. */
function pipelineBuilder(): OwnerBlockBuilder & { built: string[] } {
  const built: string[] = [];
  return {
    built,
    async build(appSlug, dir) {
      const parsed = await parseManifest(JSON.parse(await readFile(join(dir, "matrix.json"), "utf8")));
      if (!parsed.ok || parsed.manifest.runtime !== "vite" || parsed.manifest.slug !== appSlug || !parsed.manifest.build) {
        return { ok: false, code: "build_failed", detail: "bad manifest" };
      }
      await mkdir(join(dir, "dist"), { recursive: true });
      await writeFile(join(dir, "dist", "index.html"), "<!doctype html><div id=root></div>");
      built.push(appSlug);
      return { ok: true };
    },
  };
}

describe("blocks_create: rung 3 through the build pipeline", () => {
  let home: string;
  let harness: Harness;
  let builder: ReturnType<typeof pipelineBuilder>;
  let blocks: OwnerBlocks;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "bb-blocks-"));
    builder = pipelineBuilder();
    harness = await createHarness({
      ownerBlocks: async (db) => {
        const store = new OwnerBlockStore(db);
        await store.bootstrap();
        blocks = new OwnerBlocks({ homePath: home, store, builder, scaffold: scaffoldOwnerBlock, log: { warn: vi.fn() } });
        return blocks;
      },
    });
  });

  afterEach(async () => {
    await harness.close();
    await rm(home, { recursive: true, force: true });
  });

  it("refuses to make a block before the turn has read the catalog", async () => {
    const create = vi.fn(async () => ({ ok: true }));
    const deps = {
      turnId: "turn_01JF9M4TABCDEF", ownerId: OWNER, turns: { isLive: () => true },
      views: { catalog: vi.fn(async () => ({ blocks: [] })), get: vi.fn(), sources: vi.fn() },
      drafts: { patch: vi.fn(), commit: vi.fn(), patchSpace: vi.fn() },
      ask: { ask: vi.fn() }, blocks: { create },
    } as unknown as BlackboardToolDeps;
    const tools = Object.fromEntries(blackboardToolDefinitions(deps).map((tool) => [tool.name, tool]));
    const input = { manifest: radialClockManifest(), source: RADIAL_CLOCK_SOURCE };

    const early = await tools.blocks_create!.handler(input);
    expect(early.isError).toBe(true);
    expect(early.content[0]!.text).toMatch(/views_catalog first/);
    expect(create).not.toHaveBeenCalled();

    await tools.views_catalog!.handler({});
    expect((await tools.blocks_create!.handler(input)).isError).toBeUndefined();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("builds the block, writes block.json, adds owner.<slug> to the catalog and commits a view that uses it", async () => {
    const { id } = await harness.createMoney();
    let catalogAfter: Array<{ type: string }> = [];
    harness.setScript(async (tools) => {
      const before = (await tools.views_catalog!({})).data.blocks as Array<{ type: string }>;
      expect(before.some((block) => block.type === "owner.radial-clock")).toBe(false);
      const made = await tools.blocks_create!({ manifest: radialClockManifest(), source: RADIAL_CLOCK_SOURCE });
      expect(made.data).toMatchObject({ ok: true, type: "owner.radial-clock", revision: 1 });
      catalogAfter = (await tools.views_catalog!({})).data.blocks;
      const add = [{ op: "add", path: "/root/children/-", value: { id: "n_clock", type: "owner.radial-clock", layout: { span: 12 } } }];
      expect((await tools.views_patch!({ viewId: id, ops: add, note: "Add the clock" })).data.ok).toBe(true);
      await tools.views_commit!({ viewId: id, summary: "Made a new block for meeting arcs" });
    });
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "A radial clock with my meetings as arcs", model: "auto", context: { viewId: id } });
    await until(() => harness.compose.get(OWNER, turnId)?.status === "done");

    expect(builder.built).toEqual(["block-radial-clock"]);
    const bundle = join(home, "apps", "block-radial-clock");
    expect(JSON.parse(await readFile(join(bundle, "block.json"), "utf8"))).toMatchObject({ type: "owner.radial-clock", summary: radialClockManifest().summary });
    expect(JSON.parse(await readFile(join(bundle, "matrix.json"), "utf8"))).toMatchObject({ slug: "block-radial-clock", runtime: "vite", hidden: true });
    expect(await readFile(join(bundle, "src", "Block.jsx"), "utf8")).toBe(RADIAL_CLOCK_SOURCE);
    expect(catalogAfter.find((block) => block.type === "owner.radial-clock")).toMatchObject({ summary: radialClockManifest().summary });
    expect((await blocks.list(OWNER)).map((block) => block.type)).toEqual(["owner.radial-clock"]);
    const { view } = await harness.repository.getView(OWNER, id);
    expect(view.root.children?.at(-1)).toMatchObject({ id: "n_clock", type: "owner.radial-clock" });
    expect(harness.frames.some((frame) => frame.type === "compose.status" && frame.text === "Making a new block")).toBe(true);
  });

  it("refuses a node naming an owner-made block that was never built", async () => {
    const { id } = await harness.createMoney();
    let refused: unknown;
    harness.setScript(async (tools) => {
      const add = [{ op: "add", path: "/root/children/-", value: { id: "n_ghost", type: "owner.ghost", layout: { span: 12 } } }];
      refused = (await tools.views_patch!({ viewId: id, ops: add, note: "Add a ghost" })).data;
    });
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Add a ghost", model: "auto", context: { viewId: id } });
    await until(() => ["done", "failed"].includes(harness.compose.get(OWNER, turnId)?.status ?? ""));
    expect(refused).toMatchObject({ ok: false, issues: [{ rule: "unknown-type" }] });
  });

  it("lets a turn retry a failed build once with the build error, then stops", async () => {
    let calls = 0;
    builder.build = async () => {
      calls += 1;
      return { ok: false, code: "build_failed", detail: `${home}/system/blackboard/builds/x/src/Block.jsx: Unexpected token` };
    };
    const { id } = await harness.createMoney();
    const answers: unknown[] = [];
    harness.setScript(async (tools) => {
      await tools.views_catalog!({});
      for (let attempt = 0; attempt < 3; attempt += 1) {
        answers.push((await tools.blocks_create!({ manifest: radialClockManifest(), source: RADIAL_CLOCK_SOURCE })).data);
      }
    });
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "A radial clock", model: "auto", context: { viewId: id } });
    await until(() => ["done", "failed"].includes(harness.compose.get(OWNER, turnId)?.status ?? ""));
    expect(calls).toBe(2);
    expect(answers[0]).toMatchObject({ ok: false, code: "build_failed", detail: expect.stringContaining("Unexpected token") });
    expect(JSON.stringify(answers[0])).not.toContain(home);
    expect(answers[2]).toMatchObject({ ok: false, code: "stop" });
  });

  it("joins a block's declared scopes to the scope list of every view that uses it", () => {
    const view = moneyView();
    view.root.children!.push({ id: "n_clock", type: "owner.radial-clock", layout: { span: 12 } });
    const without = requiredViewScopes(view);
    const scopes = requiredViewScopes(view, (type) => (type === "owner.radial-clock" ? ["files.read"] : undefined));
    expect(without.has("files.read")).toBe(false);
    expect(scopes.has("files.read")).toBe(true);
    expect([...without].every((scope) => scopes.has(scope))).toBe(true);
  });
});
