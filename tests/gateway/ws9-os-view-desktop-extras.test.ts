import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { KyselyPGlite } from "kysely-pglite";
import {
  OsViewStateResponseSchema,
  OsViewStateWithExtrasResponseSchema,
  type OsViewStateResponse,
} from "@matrix-os/contracts";
import { OsViewStateRepository } from "../../packages/gateway/src/os-view-state/repository.js";
import { createOsViewStateRoutes } from "../../packages/gateway/src/os-view-state/routes.js";
import { ws9FeatureEnabled } from "../../packages/gateway/src/os-view-state/ws9-feature-gate.js";

function mutationId(seed: string): string {
  return `osvm_${seed.repeat(32).slice(0, 32)}`;
}

describe("WS-9 desktop extras on the OS-view state", () => {
  let pglite: InstanceType<typeof KyselyPGlite>;
  let repository: OsViewStateRepository;
  let enabled: boolean;
  let changes: OsViewStateResponse[];
  let app: Hono;

  beforeEach(async () => {
    pglite = await KyselyPGlite.create();
    repository = new OsViewStateRepository(pglite.dialect);
    await repository.bootstrap();
    enabled = true;
    changes = [];
    app = new Hono();
    app.route("/api/os-view-state", createOsViewStateRoutes({
      repository,
      getOwnerId: () => "owner-1",
      onChanged: (_owner, state) => changes.push(state),
      desktopExtrasEnabled: () => enabled,
    }));
  });

  afterEach(async () => {
    await repository.destroy();
  });

  function patch(body: unknown) {
    return app.request("/api/os-view-state", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("keeps the v1 response strict for old clients that never ask for extras", async () => {
    await patch({
      baseRevision: 1,
      mutationId: mutationId("a"),
      patch: { desktopExtras: { preferences: { sortBy: "name" } } },
    });
    const response = await app.request("/api/os-view-state");
    expect(response.status).toBe(200);
    // An old Electron build parses with the strict v1 schema: unknown keys would fail it.
    expect(OsViewStateResponseSchema.safeParse(await response.json()).success).toBe(true);
  });

  it("returns and persists extras only when asked, sharing the document revision", async () => {
    const initial = OsViewStateWithExtrasResponseSchema.parse(
      await (await app.request("/api/os-view-state?include=desktopExtras")).json(),
    );
    expect(initial.desktopExtras.preferences).toEqual({
      sortBy: null, iconSize: "m", showIcons: true, nothingOpenHintDismissed: false,
    });

    const response = await patch({
      baseRevision: initial.revision,
      mutationId: mutationId("b"),
      patch: {
        desktopExtras: {
          preferences: { iconSize: "l", showIcons: false },
          iconMeta: { "apps/demo": { addedAt: "2026-12-08T00:00:00.000Z", badge: "new" } },
        },
      },
    });
    expect(response.status).toBe(200);
    const updated = OsViewStateWithExtrasResponseSchema.parse(await response.json());
    expect(updated.revision).toBe(initial.revision + 1);
    expect(updated.desktopExtras.preferences.iconSize).toBe("l");
    expect(changes.at(-1)?.revision).toBe(updated.revision);

    const reloaded = OsViewStateWithExtrasResponseSchema.parse(
      await (await app.request("/api/os-view-state?include=desktopExtras")).json(),
    );
    expect(reloaded.desktopExtras.preferences.showIcons).toBe(false);
    expect(reloaded.desktopExtras.iconMeta["apps/demo"]).toEqual({ addedAt: "2026-12-08T00:00:00.000Z", badge: "new" });

    const cleared = OsViewStateWithExtrasResponseSchema.parse(await (await patch({
      baseRevision: reloaded.revision,
      mutationId: mutationId("c"),
      patch: { desktopExtras: { iconMeta: { "apps/demo": null } } },
    })).json());
    expect(cleared.desktopExtras.iconMeta).toEqual({});
  });

  it("lets exactly one of two writers at the same base revision win", async () => {
    // A second repository object (its own transactions) on the same database.
    const second = new OsViewStateRepository(repository.kysely);
    const secondApp = new Hono();
    secondApp.route("/api/os-view-state", createOsViewStateRoutes({
      repository: second,
      getOwnerId: () => "owner-1",
      desktopExtrasEnabled: () => true,
    }));
    await app.request("/api/os-view-state");
    const send = (target: Hono, seed: string, sortBy: string) => target.request("/api/os-view-state", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: 1, mutationId: mutationId(seed), patch: { desktopExtras: { preferences: { sortBy } } } }),
    });
    const statuses = (await Promise.all([send(app, "d", "name"), send(secondApp, "e", "kind")]))
      .map((response) => response.status)
      .sort();
    expect(statuses).toEqual([200, 409]);
  });

  it("writes a document patch and an extras patch atomically in one revision", async () => {
    const response = await patch({
      baseRevision: 1,
      mutationId: mutationId("f"),
      patch: {
        desktop: { icons: [{ path: "__chat__", x: 20, y: 20 }] },
        desktopExtras: { preferences: { sortBy: "name" } },
      },
    });
    const state = OsViewStateWithExtrasResponseSchema.parse(await response.json());
    expect(state.revision).toBe(2);
    expect(state.document.desktop.icons).toEqual([{ path: "__chat__", x: 20, y: 20 }]);
    expect(state.desktopExtras.preferences.sortBy).toBe("name");
  });

  it("answers 503 unavailable for extras when the flag is off and keeps the v1 path", async () => {
    enabled = false;
    const read = await app.request("/api/os-view-state?include=desktopExtras");
    expect(read.status).toBe(503);
    await expect(read.json()).resolves.toEqual({ error: "unavailable" });

    const write = await patch({
      baseRevision: 1,
      mutationId: mutationId("7"),
      patch: { desktopExtras: { preferences: { sortBy: "name" } } },
    });
    expect(write.status).toBe(503);

    const v1 = await patch({ baseRevision: 1, mutationId: mutationId("8"), patch: { pinnedApps: ["__chat__"] } });
    expect(v1.status).toBe(200);
    expect(OsViewStateResponseSchema.parse(await v1.json()).document.pinnedApps).toEqual(["__chat__"]);
  });

  it("rejects an oversized or malformed extras patch without writing", async () => {
    const bad = await patch({
      baseRevision: 1,
      mutationId: mutationId("9"),
      patch: { desktopExtras: { preferences: { iconSize: "xl" } } },
    });
    expect(bad.status).toBe(400);
    const state = OsViewStateWithExtrasResponseSchema.parse(
      await (await app.request("/api/os-view-state?include=desktopExtras")).json(),
    );
    expect(state.revision).toBe(1);
  });
});

describe("WS-9 feature gate (swarm stub of WS-2 featureGate)", () => {
  it("needs both the umbrella and the workstream flag, and fails closed", () => {
    expect(ws9FeatureEnabled({})).toBe(false);
    expect(ws9FeatureEnabled({ MATRIX_FLAGS: "studio_v2" })).toBe(false);
    expect(ws9FeatureEnabled({ MATRIX_FLAGS: "studio_v2_ws9" })).toBe(false);
    expect(ws9FeatureEnabled({ MATRIX_FLAGS: "studio_v2, studio_v2_ws9" })).toBe(true);
    expect(ws9FeatureEnabled({ MATRIX_FLAGS: "all" })).toBe(true);
    expect(ws9FeatureEnabled({ MATRIX_FLAGS: "all,-studio_v2_ws9" })).toBe(false);
    // A child is off while its parent is off.
    expect(ws9FeatureEnabled({ MATRIX_FLAGS: "all,-studio_v2" })).toBe(false);
  });
});

describe("WS-9 v1 patch that asks for extras", () => {
  it("returns the extras shape for a pinnedApps-only patch when include=desktopExtras is set", async () => {
    const pglite = await KyselyPGlite.create();
    const repository = new OsViewStateRepository(pglite.dialect);
    await repository.bootstrap();
    const app = new Hono();
    app.route("/api/os-view-state", createOsViewStateRoutes({ repository, getOwnerId: () => "owner-1", desktopExtrasEnabled: () => true }));
    await app.request("/api/os-view-state");
    const response = await app.request("/api/os-view-state?include=desktopExtras", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: 1, mutationId: `osvm_${"5".repeat(32)}`, patch: { pinnedApps: ["apps/a"] } }),
    });
    const state = OsViewStateWithExtrasResponseSchema.parse(await response.json());
    expect(state.document.pinnedApps).toEqual(["apps/a"]);
    expect(state.desktopExtras.schemaVersion).toBe(1);
    await repository.destroy();
  });
});
describe("WS-9 desktop extras caps after merging", () => {
  it("answers 400, not 500, when a patch would push icon records past 512", async () => {
    const pglite = await KyselyPGlite.create();
    const repository = new OsViewStateRepository(pglite.dialect);
    await repository.bootstrap();
    const app = new Hono();
    app.route("/api/os-view-state", createOsViewStateRoutes({ repository, getOwnerId: () => "owner-1", desktopExtrasEnabled: () => true }));
    await app.request("/api/os-view-state");
    const meta = (from: number, count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`apps/a${from + index}`, { addedAt: "2026-12-08T00:00:00.000Z" }]));
    const send = (baseRevision: number, seed: string, iconMeta: Record<string, unknown>) => app.request("/api/os-view-state", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision, mutationId: `osvm_${seed.repeat(32)}`, patch: { desktopExtras: { iconMeta } } }),
    });
    expect((await send(1, "1", meta(0, 512))).status).toBe(200);
    const over = await send(2, "2", meta(1000, 1));
    expect(over.status).toBe(400);
    await expect(over.json()).resolves.toEqual({ error: "Too many desktop items" });
    await repository.destroy();
  });
});
