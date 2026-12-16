// Spec 2797 → Today's Matrix, rebuilt with views; Decisions → Empty first
// board (D1, T091-T092). Faults caught: a starter space that the validator
// would refuse (so choosing it fails for every owner); a starter whose blocks
// do not draw, or whose apps are not drawn by the host's app frame; choosing a
// starter that skips the owner's revision, duplicates views on a retry, leaves
// the space pointing at a view that is not there, or lands for another owner;
// a starter read from outside the OS template folder; the route answering
// without an owner, with the flag off, or with server details.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { BlackboardView, ViewNode } from "@matrix-os/contracts/blackboard";
import { AppFrameProvider, BlockThemeProvider, type AppFrameRequest } from "../../packages/blocks/src/index";
import { BlackboardRepository } from "../../packages/gateway/src/blackboard/repository.js";
import { BlackboardService } from "../../packages/gateway/src/blackboard/service.js";
import { BlackboardSubscriptionHub } from "../../packages/gateway/src/blackboard/subscriptions.js";
import { createBlockCatalog, validateView, viewValidator } from "../../packages/gateway/src/blackboard/validate.js";
import { STARTER_IDS, StarterLibrary, installStarter, type StarterId } from "../../packages/gateway/src/blackboard/starters.js";
import { createStarterRoutes } from "../../packages/gateway/src/blackboard/starter-routes.js";
import { Renderer, type SourceResults } from "../../shell/src/blackboard/host/Renderer";
import { STARTER_SPACES } from "../../shell/src/blackboard/host/types";

const HOME = resolve(__dirname, "../../home");
const OWNER = "user_a";
const OTHER = "user_b";
const catalog = createBlockCatalog();

/** Rows shaped like each operation's contract, so bindings meet real shapes. */
const SAMPLE: Record<string, unknown> = {
  "apps.list": ["notes", "calendar", "todo", "whiteboard", "expense-tracker", "docs"].map((slug) => ({ slug, name: slug, description: "", category: "" })),
  "chats.list": [{ id: "chat_1", title: "Import recipes", preview: "Done", lifecycle: "active", attention: "none", status: "idle", messageCount: 3, updatedAt: "2026-12-15T09:00:00.000Z" }],
  "agents.list": [
    { id: "sess_1", agent: "claude", status: "running", project: "recipes", startedAt: "2026-12-15T08:00:00.000Z", lastActivityAt: "2026-12-15T09:00:00.000Z" },
    { id: "sess_2", agent: "codex", status: "waiting", project: "recipes", startedAt: "2026-12-15T08:00:00.000Z", lastActivityAt: "2026-12-15T09:00:00.000Z" },
  ],
  "notifications.list": [{ id: "nt_1", kind: "chat", source: "Builder", title: "Builder needs you", preview: "Merge?", urgency: "high", chatId: "chat_1", at: "2026-12-15T09:00:00.000Z" }],
  "routines.list": [{ id: "rt_1", name: "Morning brief", schedule: "weekdays 07:30", lastRunAt: "2026-12-15T07:30:00.000Z", createdAt: "2026-12-01T07:30:00.000Z" }],
};

function results(view: BlackboardView): SourceResults {
  return Object.fromEntries(Object.entries(view.sources).map(([name, source]) => {
    const op = "op" in source ? source.op : "";
    return [name, Object.hasOwn(SAMPLE, op) ? { ok: true as const, data: SAMPLE[op] } : { ok: false as const }];
  }));
}

function allNodes(node: ViewNode): ViewNode[] {
  return [node, ...(node.children ?? []).flatMap(allNodes)];
}

const nodeIds = (node: ViewNode) => allNodes(node).map((each) => each.id);

const library = new StarterLibrary({ homePath: HOME });

describe("starter spaces in home/shell-templates", () => {
  it("offers exactly the four starters the empty board lists", () => {
    expect([...STARTER_IDS]).toEqual(STARTER_SPACES.map((space) => space.id));
  });

  it.each(STARTER_IDS)("%s validates as the owner's own view, with no rule set aside", async (id) => {
    const starter = await library.load(id);
    expect(starter.name).toBe(STARTER_SPACES.find((space) => space.id === id)!.label);
    const view = { ...starter.home, id: "view_01JF9M4TAAAAAAAAAAAAAAAAAA" } as BlackboardView;
    expect(validateView(view, { catalog, author: "owner" })).toEqual([]);
    expect(JSON.stringify(view)).not.toContain("override");
  });

  it.each(STARTER_IDS)("%s draws every block, and its apps in the host's app frame", async (id) => {
    const starter = await library.load(id);
    const view = { ...starter.home, id: "view_01JF9M4TAAAAAAAAAAAAAAAAAA" } as BlackboardView;
    const frames: AppFrameRequest[] = [];
    const render = (request: AppFrameRequest) => {
      frames.push(request);
      return createElement("iframe", { title: `app ${request.slug}`, "data-app-path": `matrix-app:${request.slug}` });
    };
    const markup = renderToStaticMarkup(
      createElement(BlockThemeProvider, { theme: starter.theme },
        createElement(AppFrameProvider, { render },
          createElement(Renderer, { view, results: results(view), width: 1240 }))),
    );
    for (const nodeId of nodeIds(view.root)) expect(markup, nodeId).toContain(`data-node-id="${nodeId}"`);
    expect(markup).not.toContain("This could not load");
    const hosted = allNodes(view.root).filter((node) => node.type === "app.window" || node.type === "app.live");
    expect(frames).toHaveLength(hosted.length);
    for (const frame of frames) expect(markup).toContain(`data-app-path="matrix-app:${frame.slug}"`);
  });

  it("refuses a starter folder that is a symlink out of the template folder", async () => {
    const home = await mkdtemp(join(tmpdir(), "bb-starters-"));
    try {
      await mkdir(join(home, "shell-templates"), { recursive: true });
      const outside = await mkdtemp(join(tmpdir(), "bb-outside-"));
      await writeFile(join(outside, "space.json"), "{}");
      await symlink(outside, join(home, "shell-templates", "desktop"));
      await expect(new StarterLibrary({ homePath: home }).load("desktop")).rejects.toThrow();
      await rm(outside, { recursive: true, force: true });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("refuses a starter whose template breaks the space schema", async () => {
    const home = await mkdtemp(join(tmpdir(), "bb-starters-"));
    try {
      await mkdir(join(home, "shell-templates", "orbit"), { recursive: true });
      await writeFile(join(home, "shell-templates", "orbit", "space.json"), JSON.stringify({ name: "Orbit", theme: { preset: "neon" }, home: "home.json" }));
      await writeFile(join(home, "shell-templates", "orbit", "home.json"), "{}");
      await expect(new StarterLibrary({ homePath: home }).load("orbit")).rejects.toThrow();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("choosing a starter", () => {
  let pglite: InstanceType<typeof KyselyPGlite>;
  let repository: BlackboardRepository;

  beforeEach(async () => {
    pglite = await KyselyPGlite.create();
    repository = new BlackboardRepository(pglite.dialect, { validate: viewValidator(catalog) });
    await repository.bootstrap();
  });

  afterEach(async () => {
    await repository.destroy();
  });

  it("copies the starter into the owner's space as an owner action with a new revision", async () => {
    const before = await repository.getOrCreateSpace(OWNER);
    const starter = await library.load("orbit");
    const result = await installStarter(repository, OWNER, starter, { mutationId: "starter_1" });
    expect(result.space.revision).toBeGreaterThan(before.revision);
    expect(result.space.space.home).toBe(result.viewId);
    expect(result.space.space.views).toEqual([result.viewId]);
    expect(result.space.space.theme).toEqual(starter.theme);
    expect(result.space.space.composer).toEqual(starter.composer);
    const { view, revision } = await repository.getView(OWNER, result.viewId);
    expect(revision).toBe(1);
    expect(view.root).toEqual(starter.home.root);
    const versions = await repository.listVersions(OWNER, result.viewId, { limit: 5 });
    expect(versions.map((version) => version.author)).toEqual(["owner"]);
    // Nothing reaches another owner.
    expect((await repository.getOrCreateSpace(OTHER)).space.views).toEqual([]);
  });

  it("applies a retried choice once", async () => {
    const starter = await library.load("desktop");
    const first = await installStarter(repository, OWNER, starter, { mutationId: "starter_retry" });
    const again = await installStarter(repository, OWNER, starter, { mutationId: "starter_retry" });
    expect(again.viewId).toBe(first.viewId);
    expect(again.created).toBe(false);
    expect((await repository.listViews(OWNER, {})).length).toBe(1);
    expect(again.space.revision).toBe(first.space.revision);
  });

  it("adds a second starter beside the first and makes it home", async () => {
    const first = await installStarter(repository, OWNER, await library.load("desktop"), { mutationId: "starter_a" });
    const second = await installStarter(repository, OWNER, await library.load("daybook"), { mutationId: "starter_b" });
    expect(second.space.space.views).toEqual([first.viewId, second.viewId]);
    expect(second.space.space.home).toBe(second.viewId);
    expect(second.space.space.theme.preset).toBe("paper");
  });

  it("leaves nothing behind when the copy is refused", async () => {
    const starter = await library.load("daybook");
    // The view saves, then the space change is refused: the view must roll back with it.
    const broken = { ...starter, composer: { ...starter.composer, rest: "hidden" } } as unknown as typeof starter;
    await expect(installStarter(repository, OWNER, broken, { mutationId: "starter_bad" })).rejects.toThrow();
    const space = await repository.getOrCreateSpace(OWNER);
    expect(space.space.views).toEqual([]);
    expect(space.space.home).toBeNull();
    expect(await repository.listViews(OWNER, {})).toEqual([]);
  });
});

describe("POST /api/blackboard/starters/:id", () => {
  let pglite: InstanceType<typeof KyselyPGlite>;
  let repository: BlackboardRepository;
  let service: BlackboardService;
  let hub: BlackboardSubscriptionHub;
  let enabled: boolean;
  let user: string | null;
  let starters: Pick<StarterLibrary, "load">;
  let app: ReturnType<typeof createStarterRoutes>;

  beforeEach(async () => {
    pglite = await KyselyPGlite.create();
    repository = new BlackboardRepository(pglite.dialect, { validate: viewValidator(catalog) });
    await repository.bootstrap();
    hub = new BlackboardSubscriptionHub();
    service = new BlackboardService({ repository, catalog, hub, log: { warn: vi.fn() } });
    enabled = true;
    user = OWNER;
    starters = library;
    app = createStarterRoutes({
      service,
      starters: { load: (id: StarterId) => starters.load(id) },
      gate: { isEnabled: async () => enabled },
      getUserId: () => {
        if (!user) throw new Error("missing user");
        return user;
      },
      log: { warn: vi.fn() },
    });
  });

  afterEach(async () => {
    hub.close();
    await repository.destroy();
  });

  const post = (id: string, body: unknown) => app.request(`/starters/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("copies the starter and tells the owner's shells", async () => {
    const frames: string[] = [];
    hub.connect({ connectionId: "c1", ownerId: OWNER, send: (message) => frames.push(message) });
    const response = await post("canvas", { mutationId: "starter_route" });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { viewId: string; space: { space: { home: string } } };
    expect(body.space.space.home).toBe(body.viewId);
    expect(frames.some((frame) => frame.includes("\"view.created\""))).toBe(true);
    expect(frames.some((frame) => frame.includes("\"space.patched\""))).toBe(true);
  });

  it("answers 401 without an owner, 404 with the flag off and 400 for an unknown starter", async () => {
    user = null;
    expect((await post("canvas", { mutationId: "m1" })).status).toBe(401);
    user = OWNER;
    enabled = false;
    expect((await post("canvas", { mutationId: "m1" })).status).toBe(404);
    enabled = true;
    expect((await post("..%2Fshell", { mutationId: "m1" })).status).toBe(400);
    expect((await post("neon", { mutationId: "m1" })).status).toBe(400);
    expect((await post("canvas", { mutationId: "not ok!" })).status).toBe(400);
  });

  it("limits the body", async () => {
    const response = await post("canvas", { mutationId: "m1", padding: "x".repeat(4096) });
    expect(response.status).toBe(413);
  });

  it("answers a missing template with a generic 503, never a path", async () => {
    starters = new StarterLibrary({ homePath: join(tmpdir(), "bb-no-home") });
    const response = await post("canvas", { mutationId: "m1" });
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toMatch(/shell-templates|bb-no-home|ENOENT/);
  });
});
