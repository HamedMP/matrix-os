import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { createMatrixClient } from "@matrix-os/client";
import { APP_OS_SCOPES } from "@matrix-os/contracts/app-os";
import { invalidateAppIndexCache } from "../../packages/gateway/src/app-runtime/app-index";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { listInstalledViews } from "../../packages/gateway/src/views/installed";
import { createThemeStore } from "../../packages/gateway/src/themes/apply";
import { listThemes } from "../../packages/gateway/src/themes/catalog";

let home = "";
async function app(slug: string, extra: Record<string, unknown>) {
  await mkdir(join(home, "apps", slug), { recursive: true });
  await writeFile(join(home, "apps", slug, "matrix.json"), JSON.stringify({
    name: slug, slug, version: "1.1.0", runtime: "static", runtimeVersion: "^1.0.0", author: "nima-dev", permissions: ["terminal.list", "agents.read"], ...extra,
  }));
  invalidateAppIndexCache();
}
afterEach(async () => { unbindPublicApi(); invalidateAppIndexCache(); if (home) await rm(home, { recursive: true, force: true }); });

describe("views and themes contributed by apps", () => {
  it("lists a sandboxed view with its permissions, and excludes a malformed one with a reason", async () => {
    home = await mkdtemp(join(tmpdir(), "views-installed-"));
    await app("agents-first", { contributes: { views: [{ id: "main", title: "Agents-first", entry: "index.html" }, { id: "Bad Id", title: "x", entry: "../x" }] } });
    await app("plain", {});
    const { items, excluded } = await listInstalledViews(home);
    expect(items).toEqual([expect.objectContaining({
      id: "view:agents-first.main", tier: "sandboxed", publisher: "nima-dev", version: "1.1.0",
      permissions: [
        { scope: "terminal.list", title: APP_OS_SCOPES["terminal.list"].title },
        { scope: "agents.read", title: APP_OS_SCOPES["agents.read"].title },
      ],
    })]);
    expect(excluded).toEqual([{ app: "agents-first", reason: "invalid_contribution" }]);
  });

  // Fault: MATRIX_THIRD_PARTY_VIEWS=off still shows sandboxed views.
  it("hides sandboxed views with the third-party kill switch, keeping built-ins", async () => {
    home = await mkdtemp(join(tmpdir(), "views-kill-"));
    await app("agents-first", { contributes: { views: [{ id: "main", title: "Agents-first", entry: "index.html" }] } });
    const client = (env: Record<string, string>) => {
      unbindPublicApi();
      const server = new Hono();
      server.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
      registerPublicApi(server, { env, homePath: home, terminal: null, terminalOwnerIds: [] });
      return createMatrixClient({ platformUrl: "", gatewayUrl: "http://gw", auth: { kind: "session" },
        fetch: ((input: RequestInfo | URL, init?: RequestInit) => server.request(String(input).replace("http://gw", ""), init)) as typeof fetch });
    };
    const on = await client({ NODE_ENV: "test", MATRIX_FLAGS: "all" }).views.list();
    expect(on.items.map((v) => v.id)).toContain("view:agents-first.main");
    const off = await client({ NODE_ENV: "test", MATRIX_FLAGS: "all", MATRIX_THIRD_PARTY_VIEWS: "off" }).views.list();
    expect(off.items.map((v) => v.id)).not.toContain("view:agents-first.main");
    expect(off.items.map((v) => v.id)).toContain("studio");
  });

  it("lists and applies an app theme by its app: id", async () => {
    home = await mkdtemp(join(tmpdir(), "themes-app-"));
    await mkdir(join(home, "system"), { recursive: true });
    await app("notes", { contributes: { themes: [{ schemaVersion: 1, id: "paperish", name: "Paperish", base: "light", canvas: "#f8f5ee", accent: "#7a4e1d" }] } });
    expect((await listThemes(home)).items.find((t) => t.id === "app:notes.paperish")).toMatchObject({ source: "app", status: "ok" });
    const store = createThemeStore(home);
    expect(await store.apply({ baseRevision: 0, themeId: "app:notes.paperish" })).toMatchObject({ themeId: "app:notes.paperish", fellBack: false, dataTheme: { canvas: "#f8f5ee" } });
  });

  // Fault: many apps with themes make themes.list fail for everyone.
  it("caps app themes within the list and lists a repeated id once", async () => {
    home = await mkdtemp(join(tmpdir(), "themes-many-"));
    await mkdir(join(home, "system"), { recursive: true });
    const theme = (id: string) => ({ schemaVersion: 1, id, name: id, base: "light", canvas: "#f8f5ee", accent: "#7a4e1d" });
    for (let a = 0; a < 18; a++) await app(`themes-${a}`, { contributes: { themes: Array.from({ length: 16 }, (_, i) => theme(`t${i}`)) } });
    await app("dupes", { contributes: { themes: [theme("same"), theme("same")] } });
    const list = await listThemes(home);
    expect(list.items.length).toBeLessThanOrEqual(264);
    expect(list.skipped).toBeGreaterThan(0);
    expect(list.items.filter((t) => t.id === "app:dupes.same")).toHaveLength(1);
  });
});
