import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import {
  getOptionalRequestPrincipal, markAuthContextReady, requireRequestPrincipal, setPlatformVerifiedPrincipal,
} from "../../../packages/gateway/src/request-principal.js";
import { OsViewStateRepository } from "../../../packages/gateway/src/os-view-state/repository.js";
import { runStudioV2Modules, STUDIO_V2_MODULES, type StudioV2StartupContext } from "../../../packages/gateway/src/server/studio-v2-startup.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";

const OWNER = "D7-fixture-owner";
const OTHER_OWNER = "D7-other-owner";
const SLUG = "brain-subscriptions";
const APP_PATH = `apps/${SLUG}/index.html`;

it.each([true, false])("accepts Her suggestions with the real Desktop placer enabled=%s", async (placementEnabled) => {
  const homePath = await mkdtemp(join(tmpdir(), "ws7-d7-composer-"));
  const pglite = await createTestPGlite();
  const desktop = new OsViewStateRepository(pglite.dialect);
  let started: Awaited<ReturnType<typeof runStudioV2Modules>> | undefined;
  try {
    const appData = join(homePath, "apps", SLUG);
    await mkdir(appData, { recursive: true });
    await writeFile(join(appData, "index.html"), "<!doctype html><title>Subscriptions</title>");
    await copyFile(new URL("../../../home/apps/brain-subscriptions/matrix.json", import.meta.url), join(appData, "matrix.json"));
    await desktop.bootstrap();
    const app = new Hono();
    app.use("*", async (context, next) => {
      markAuthContextReady(context);
      setPlatformVerifiedPrincipal(context, OWNER);
      await next();
    });
    const broadcastToOwner = vi.fn();
    const log = vi.fn();
    const modules = STUDIO_V2_MODULES.filter(({ id }) => id === "ws7-brain" || id === "ws9-desktop-files");
    const ctx = {
      app, upgradeWebSocket: createNodeWebSocket({ app }).upgradeWebSocket, homePath,
      env: { NODE_ENV: "test", MATRIX_FLAGS: placementEnabled ? "all" : "all,-studio_v2_ws9" },
      ownerId: OWNER, ownerIds: [OWNER], requirePrincipal: requireRequestPrincipal, optionalPrincipal: getOptionalRequestPrincipal,
      kysely: desktop.kysely, osViewState: desktop, chatKysely: null, ownerKysely: null,
      watcher: { on: () => () => undefined, close: async () => undefined }, broadcastToOwner,
    } as StudioV2StartupContext;
    started = await runStudioV2Modules(ctx, modules, { log });
    expect(started.started).toEqual(["ws7-brain", "ws9-desktop-files"]);
    expect(started.failed).toEqual([]);
    const request = (path: string, body?: unknown) => app.request(`/api/brain/onboarding/${path}`, body === undefined ? undefined : {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    async function checkedJson(path: string, body?: unknown) {
      const response = await request(path, body);
      expect(response.status, path).toBe(200);
      return response.json();
    }
    function sessionRef(session: { id: string; revision: number }) {
      return { sessionId: session.id, baseRevision: session.revision };
    }
    const { session: hello } = await checkedJson("start", {});
    const { session: life } = await checkedJson("stage", { ...sessionRef(hello), stage: "life" });
    const { session: learned } = await checkedJson("stage", { ...sessionRef(life), stage: "learned" });
    const { session: confirmed } = await checkedJson("learned/confirm", sessionRef(learned));
    const { suggestions } = await checkedJson("suggestions");
    expect(suggestions).toEqual([expect.objectContaining({ app: SLUG, status: "pending" })]);
    const before = await desktop.getOrCreateWithExtras(OWNER);
    expect(before.document.desktop.icons.some((icon) => icon.path === APP_PATH)).toBe(false);
    const card = suggestions[0];
    const action = { decision: "accept", baseRevision: card.revision };
    expect(await checkedJson(`suggestions/${card.id}/decision`, action)).toMatchObject({ status: "accepted" });
    const placed = await desktop.getOrCreateWithExtras(OWNER);
    const positions = placed.document.desktop.icons.filter((icon) => icon.path === APP_PATH);
    expect(positions).toHaveLength(placementEnabled ? 1 : 0);
    if (placementEnabled) {
      expect(placed.desktopExtras.iconMeta[APP_PATH]).toMatchObject({ badge: "new" });
      expect(broadcastToOwner).toHaveBeenCalledWith(OWNER, expect.objectContaining({ type: "os-view:changed", revision: placed.revision }));
    } else {
      expect(placed.revision).toBe(before.revision);
    }
    const replay = await request(`suggestions/${card.id}/decision`, action);
    expect(replay.status).toBe(409);
    expect(await desktop.getOrCreateWithExtras(OWNER)).toEqual(placed);
    expect((await desktop.getOrCreateWithExtras(OTHER_OWNER)).document.desktop.icons.some((icon) => icon.path === APP_PATH)).toBe(false);
    await checkedJson("complete", sessionRef(confirmed));
    expect(await checkedJson("summary")).toMatchObject({ apps: [expect.objectContaining({ app: SLUG, path: APP_PATH })] });
  } finally {
    try { await started?.close(); } finally {
      await desktop.destroy();
      await rm(homePath, { recursive: true, force: true });
    }
  }
}, 30_000);
