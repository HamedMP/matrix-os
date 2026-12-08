import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { KyselyPGlite } from "kysely-pglite";
import { OsViewStateRepository } from "../../packages/gateway/src/os-view-state/repository.js";
import { createNewAppPlacer } from "../../packages/gateway/src/apps-created/placement.js";
import { createAppsCreatedWatcher } from "../../packages/gateway/src/apps-created/watcher.js";
import { listApps } from "../../packages/gateway/src/apps.js";
import type { FileChangeEvent } from "../../packages/gateway/src/watcher.js";

function fakeWatcher() {
  const listeners: Array<(event: FileChangeEvent) => void> = [];
  return {
    on: (listener: (event: FileChangeEvent) => void) => { listeners.push(listener); },
    emit: (path: string, event: FileChangeEvent["event"] = "add") => listeners.forEach((listener) => listener({ type: "file:change", path, event })),
  };
}

function writeApp(homePath: string, slug: string) {
  mkdirSync(join(homePath, "apps", slug), { recursive: true });
  writeFileSync(join(homePath, "apps", slug, "index.html"), "<!doctype html><title>x</title>");
  writeFileSync(join(homePath, "apps", slug, "matrix.json"), JSON.stringify({ name: `App ${slug}`, slug, version: "1.0.0", runtimeVersion: "^1.0.0", runtime: "static" }));
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("WS-9 A3 new apps land on the Desktop", () => {
  let homePath: string;
  let pglite: InstanceType<typeof KyselyPGlite>;
  let repository: OsViewStateRepository;
  let changes: number;

  beforeEach(async () => {
    homePath = mkdtempSync(join(tmpdir(), "ws9-apps-"));
    mkdirSync(join(homePath, "apps"));
    pglite = await KyselyPGlite.create();
    repository = new OsViewStateRepository(pglite.dialect);
    await repository.bootstrap();
    changes = 0;
  });

  afterEach(async () => {
    await repository.destroy();
    rmSync(homePath, { recursive: true, force: true });
  });

  function placer() {
    return createNewAppPlacer({
      repository,
      ownerId: "owner-1",
      listCatalog: () => listApps(homePath),
      onChanged: () => { changes += 1; },
      now: () => new Date("2026-12-08T03:00:00.000Z"),
    });
  }

  it("places exactly one icon with the New badge for apps/demo/matrix.json", async () => {
    writeApp(homePath, "demo");
    const watcher = fakeWatcher();
    const appsCreated = createAppsCreatedWatcher({ watcher, homePath, placeNew: placer().placeNew, settleMs: 5 });
    watcher.emit("apps/demo/matrix.json");
    watcher.emit("apps/demo/matrix.json");
    watcher.emit("apps/demo/matrix.json", "change");
    // Poll instead of a fixed sleep: a loaded test machine can take longer than 80 ms.
    for (let attempt = 0; attempt < 100 && changes === 0; attempt += 1) await wait(20);
    await wait(40);
    const state = await repository.getOrCreateWithExtras("owner-1");
    const demo = state.document.desktop.icons.filter((icon) => icon.path.startsWith("apps/demo"));
    expect(demo).toHaveLength(1);
    expect(state.desktopExtras.iconMeta[demo[0]!.path]).toEqual({ addedAt: "2026-12-08T03:00:00.000Z", badge: "new" });
    expect(changes).toBe(1);
    appsCreated.close();
  });

  it("never places the same app twice, even after Undo removed the icon", async () => {
    writeApp(homePath, "demo");
    const { placeNew } = placer();
    expect(await placeNew("demo")).toBe("added");
    const state = await repository.getOrCreateWithExtras("owner-1");
    const path = state.document.desktop.icons.find((icon) => icon.path.startsWith("apps/demo"))!.path;
    // Undo removes the placement but keeps the addedAt record (the app stays).
    await repository.patchWithExtras("owner-1", {
      baseRevision: state.revision,
      mutationId: `osvm_${"a".repeat(32)}`,
      patch: {
        desktop: { icons: state.document.desktop.icons.filter((icon) => icon.path !== path) },
        desktopExtras: { iconMeta: { [path]: { addedAt: state.desktopExtras.iconMeta[path]!.addedAt } } },
      },
    });
    expect(await placeNew("demo")).toBe("already-present");
    const after = await repository.getOrCreateWithExtras("owner-1");
    expect(after.document.desktop.icons.some((icon) => icon.path === path)).toBe(false);
  });

  it("gives two apps created at once different slots", async () => {
    writeApp(homePath, "one");
    writeApp(homePath, "two");
    const { placeNew } = placer();
    const results = await Promise.all([placeNew("one"), placeNew("two")]);
    expect(results).toEqual(["added", "added"]);
    const icons = (await repository.getOrCreateWithExtras("owner-1")).document.desktop.icons;
    const one = icons.find((icon) => icon.path.startsWith("apps/one"))!;
    const two = icons.find((icon) => icon.path.startsWith("apps/two"))!;
    expect(`${one.x},${one.y}`).not.toBe(`${two.x},${two.y}`);
    expect(new Set(icons.map((icon) => `${icon.x},${icon.y}`)).size).toBe(icons.length);
  });

  it("drains pending placements on shutdown", async () => {
    writeApp(homePath, "demo");
    const watcher = fakeWatcher();
    const appsCreated = createAppsCreatedWatcher({ watcher, homePath, placeNew: placer().placeNew, settleMs: 50 });
    watcher.emit("apps/demo/matrix.json");
    expect(appsCreated.pendingCount()).toBe(1);
    appsCreated.close();
    expect(appsCreated.pendingCount()).toBe(0);
    await wait(100);
    expect((await repository.getOrCreateWithExtras("owner-1")).document.desktop.icons.some((icon) => icon.path.startsWith("apps/demo"))).toBe(false);
  });

  it("places an app created just before a restart on the next start, once", async () => {
    writeApp(homePath, "demo");
    const first = createAppsCreatedWatcher({ watcher: fakeWatcher(), homePath, placeNew: placer().placeNew, settleMs: 5 });
    await first.reconcileRecent();
    await wait(60);
    first.close();
    const second = createAppsCreatedWatcher({ watcher: fakeWatcher(), homePath, placeNew: placer().placeNew, settleMs: 5 });
    await second.reconcileRecent();
    await wait(60);
    second.close();
    const icons = (await repository.getOrCreateWithExtras("owner-1")).document.desktop.icons;
    expect(icons.filter((icon) => icon.path.startsWith("apps/demo"))).toHaveLength(1);
  });

  it("ignores manifests outside apps/<slug>/matrix.json", async () => {
    const watcher = fakeWatcher();
    const calls: string[] = [];
    const appsCreated = createAppsCreatedWatcher({ watcher, homePath, placeNew: async (slug) => { calls.push(slug); return "added"; }, settleMs: 1 });
    watcher.emit("apps/demo/nested/matrix.json");
    watcher.emit("apps/../matrix.json");
    watcher.emit("apps/Bad Slug/matrix.json");
    await wait(20);
    expect(calls).toEqual([]);
    appsCreated.close();
  });
});

describe("WS-9 desktop.icons.placeNew port (D20)", () => {
  it("is provided to other Studio v2 modules when the Desktop is on", async () => {
    const { runStudioV2Modules, STUDIO_V2_MODULES } = await import("../../packages/gateway/src/server/studio-v2-startup.js");
    const { DESKTOP_ICONS_PLACE_NEW_PORT } = await import("../../packages/gateway/src/server/ws9-routes.js");
    const { Hono } = await import("hono");
    const pglite = await KyselyPGlite.create();
    const repository = new OsViewStateRepository(pglite.dialect);
    await repository.bootstrap();
    const homePath = mkdtempSync(join(tmpdir(), "ws9-port-"));
    mkdirSync(join(homePath, "apps"));
    writeApp(homePath, "demo");
    let seen: unknown = null;
    const consumer = { id: "ws7-test", start: async (ctx: { ports: { get: (port: typeof DESKTOP_ICONS_PLACE_NEW_PORT) => unknown } }) => { seen = ctx.ports.get(DESKTOP_ICONS_PLACE_NEW_PORT); } };
    const started = await runStudioV2Modules({
      app: new Hono(), upgradeWebSocket: (() => () => undefined) as never, env: { MATRIX_FLAGS: "all" }, homePath,
      ownerId: "owner-1", watcher: fakeWatcher(), osViewState: repository, broadcastToOwner: () => {},
      requirePrincipal: () => ({ userId: "owner-1" }),
    } as never, [...STUDIO_V2_MODULES.filter((module) => module.id === "ws9-desktop-files"), consumer as never], { log: () => {} });
    expect(started.failed).toEqual([]);
    const port = seen as { placeNew(slug: string): Promise<string> } | null;
    expect(port).not.toBeNull();
    expect(await port!.placeNew("demo")).toBe("added");
    await started.close();
    await repository.destroy();
    rmSync(homePath, { recursive: true, force: true });
  });

  it("retries a temporary placement failure instead of losing the icon", async () => {
    const watcher = fakeWatcher();
    const results: Array<"failed" | "added"> = ["failed", "added"];
    const calls: string[] = [];
    const appsCreated = createAppsCreatedWatcher({
      watcher, homePath: "/nonexistent", settleMs: 1, retryMs: 5,
      placeNew: async (slug) => { calls.push(slug); return results.shift() ?? "already-present"; },
    });
    watcher.emit("apps/demo/matrix.json");
    for (let attempt = 0; attempt < 50 && calls.length < 2; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(calls).toEqual(["demo", "demo"]);
    appsCreated.close();
  });
});
