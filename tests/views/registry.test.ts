import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, describe, expect, it } from "vitest";
import { createMatrixClient } from "@matrix-os/client";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { listViews } from "../../packages/gateway/src/views/registry";

const viewOf = (id: string) => ({
  id, title: "Agents first", description: "Agents on the left", icon: "agents", tier: "sandboxed" as const, publisher: "acme",
  publisherVerified: false, version: "0.1.0", enabled: true, isDefault: false, permissions: [], state: "ready" as const, skin: false,
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { unbindPublicApi(); for (const fn of cleanups.splice(0)) await fn(); });

describe("view registry", () => {
  it("lists built-ins first in picker order, then skins, then installed views", async () => {
    const list = await listViews({ disabled: async () => new Set(), installed: async () => ({ items: [viewOf("view:acme.agents-first")], excluded: [] }) });
    expect(list.items.map((view) => view.id)).toEqual(["studio", "canvas", "desktop", "view:matrix.xp-classic", "view:matrix.win11", "view:acme.agents-first"]);
    expect(list.items.filter((view) => view.isDefault).map((view) => view.id)).toEqual(["studio"]);
  });

  // Fault: a duplicate id shadows a built-in, or disabling the default leaves no view to land on.
  it("excludes a duplicate id with a reason and never disables the default view", async () => {
    const list = await listViews({ disabled: async () => new Set(["studio", "view:matrix.win11"]), installed: async () => ({ items: [viewOf("view:matrix.win11")], excluded: [] }) });
    expect(list.excluded).toEqual([{ app: "matrix.win11", reason: "duplicate_id" }]);
    expect(list.items.find((view) => view.id === "studio")).toMatchObject({ enabled: true, state: "ready" });
    expect(list.items.find((view) => view.id === "view:matrix.win11")).toMatchObject({ enabled: false, state: "disabled" });
  });

  // Codex re-review P3: Settings showed "publisher.layout" (a view-id fragment) where the app name belongs.
  it("names the originating app on duplicate and over-limit exclusions", async () => {
    const list = await listViews({ disabled: async () => new Set(), installed: async () => ({ items: [{ ...viewOf("view:matrix.win11"), app: "win11-remix" }], excluded: [] }) });
    expect(list.excluded).toEqual([{ app: "win11-remix", reason: "duplicate_id" }]);
    expect(list.items.some((view) => "app" in view)).toBe(false);
  });

  it("serves views.* end to end through the client", async () => {
    unbindPublicApi();
    const pglite = await KyselyPGlite.create();
    const kysely = new Kysely<any>({ dialect: pglite.dialect });
    cleanups.push(() => kysely.destroy());
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
    registerPublicApi(app, { env: { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api" }, terminal: null, terminalOwnerIds: [], ownerDb: () => kysely });
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: "http://gw", auth: { kind: "session" },
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => app.request(String(input).replace("http://gw", ""), init)) as typeof fetch });
    expect((await client.views.list()).items).toHaveLength(5);
    expect(await client.views.state.patch({ view: "studio", baseRevision: 0, document: { tab: "chat" } })).toEqual({ view: "studio", revision: 1 });
    await expect(client.views.state.patch({ view: "studio", baseRevision: 0, document: {} })).rejects.toMatchObject({ code: "conflict" });
    expect((await client.views.state.get({ view: "studio" })).document).toEqual({ tab: "chat" });
    await client.views.disable({ view: "view:matrix.win11" });
    expect((await client.views.list()).items.find((view) => view.id === "view:matrix.win11")?.enabled).toBe(false);
    await expect(client.views.disable({ view: "studio" })).rejects.toMatchObject({ code: "denied" });
  });
});
