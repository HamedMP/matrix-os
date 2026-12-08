import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely, sql } from "kysely";
import { ViewIdSchema } from "@matrix-os/contracts/view-registry";
import { invalidateAppIndexCache } from "../../packages/gateway/src/app-runtime/app-index";
import { directoryBinding } from "../../packages/gateway/src/app-os/trust";
import { listInstalledViews } from "../../packages/gateway/src/views/installed";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TOKEN_SCOPE_BUNDLES, type ApiAccessClaims } from "@matrix-os/contracts/public-api";
import { decideTokenCall } from "../../packages/gateway/src/public-api/token-admission";
import { requiredAppOsScope } from "@matrix-os/contracts/app-os";
import { clearOperationHandlers, createOperationHandlerLookup } from "../../packages/gateway/src/public-api/operation-handlers";
import { registerViewOperations } from "../../packages/gateway/src/views/operations";

let kysely: Kysely<any>;
let home: string;
let registration: ReturnType<typeof registerViewOperations>;
const prefix = "a".repeat(32);
const longView = (suffix: string) => `view:${prefix}${suffix}.main`;

async function installApp(slug: string, dir = slug) {
  const appDir = join(home, "apps", dir);
  await mkdir(appDir, { recursive: true });
  await writeFile(join(appDir, "matrix.json"), JSON.stringify({
    name: slug, slug, version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0",
    contributes: { views: [{ id: "main", title: "Main", entry: "index.html" }] },
  }));
  invalidateAppIndexCache();
  return { identity: dir, binding: (await directoryBinding(appDir))! };
}

async function seedLegacySlot(view = longView("")) {
  await lookup("views.state.get")!(principal, { view: "studio" }, owner);
  await sql`INSERT INTO os_view_slots (owner_id, view_id, revision, document, enabled)
    VALUES ('default', ${view}, 7, '{"legacy":true}'::jsonb, false)`.execute(kysely);
}
const principal = { userId: "default", source: "session" } as never;
beforeEach(async () => {
  clearOperationHandlers();
  const pglite = await KyselyPGlite.create();
  kysely = new Kysely<any>({ dialect: pglite.dialect });
  home = await mkdtemp(join(tmpdir(), "view-slots-"));
  registration = registerViewOperations({ kysely: () => kysely, homePath: home });
}, 30_000);
afterEach(async () => {
  clearOperationHandlers();
  invalidateAppIndexCache();
  await registration.close();
  await kysely.destroy();
  await rm(home, { recursive: true, force: true });
});

const lookup = createOperationHandlerLookup({ isEnabled: async () => true });
const owner = { identity: "matrix-owner", binding: "owner" };

describe("views.state binding (Codex P0)", () => {
  // Fault: an app with views.state read or replaced another view's state.
  it("lets an app reach only its own view slots", async () => {
    const app = await installApp("agents-first", "nested/different-directory");
    const patch = lookup("views.state.patch")!;
    const get = lookup("views.state.get")!;
    expect(await patch(principal, { view: "view:agents-first.main", baseRevision: 0, document: { a: 1 } }, app)).toMatchObject({ ok: true });
    expect(await get(principal, { view: "view:agents-first.main" }, app)).toMatchObject({ ok: true, result: { document: { a: 1 } } });
    for (const view of ["view:other.main", "studio", "view:agents-firstx.main", "view:agents-first.undeclared"]) {
      expect(await get(principal, { view }, app), view).toMatchObject({ ok: false, error: { code: "denied" } });
      expect(await patch(principal, { view, baseRevision: 0, document: {} }, app), view).toMatchObject({ ok: false, error: { code: "denied" } });
    }
  });

  it("gives apps with a shared 32-character prefix distinct declared slots", async () => {
    const first = await installApp(`${prefix}-one`);
    const second = await installApp(`${prefix}-two`);
    const ids = [longView("-one"), longView("-two")];
    expect((await listInstalledViews(home)).items.map((view) => view.id)).toEqual(ids);
    for (const [view, caller, other] of [[ids[0], first, second], [ids[1], second, first]] as const) {
      expect(ViewIdSchema.safeParse(view).success).toBe(true);
      const get = lookup("views.state.get")!;
      const patch = lookup("views.state.patch")!;
      expect(await patch(principal, { view, baseRevision: 0, document: { view } }, caller)).toMatchObject({ ok: true });
      expect(await get(principal, { view }, caller)).toMatchObject({ ok: true, result: { document: { view } } });
      expect(await get(principal, { view }, other)).toMatchObject({ ok: false, error: { code: "denied" } });
      expect(await patch(principal, { view, baseRevision: 1, document: {} }, other)).toMatchObject({ ok: false, error: { code: "denied" } });
      expect(await get(principal, { view: longView("") }, caller)).toMatchObject({ ok: false, error: { code: "denied" } });
    }
  });

  it("quarantines a truncated legacy slot after the original app is replaced", async () => {
    const original = `${prefix}-old`;
    await installApp(original);
    await seedLegacySlot();
    await rm(join(home, "apps", original), { recursive: true });
    const replacement = await installApp(`${prefix}-new`);
    const get = lookup("views.state.get")!;
    expect(await get(principal, { view: longView("-new") }, replacement)).toMatchObject({
      ok: true, result: { revision: 0, document: {} },
    });
    expect(await kysely.selectFrom("os_view_slots").select(["view_id", "revision"]).execute()).toEqual([
      { view_id: `legacy:${longView("")}`, revision: 7 },
    ]);
  });

  it("migrates an exact short legacy slug with its revision and disabled state", async () => {
    const view = "view:short.main";
    await seedLegacySlot(view);
    const app = await installApp("short");
    await installApp("short-other");
    expect(await lookup("views.state.get")!(principal, { view }, app)).toMatchObject({
      ok: true, result: { view, revision: 7, document: { legacy: true } },
    });
    expect(await lookup("views.list")!(principal, {}, owner)).toMatchObject({
      result: { items: expect.arrayContaining([expect.objectContaining({ id: view, state: "disabled" })]) },
    });
    expect(await kysely.selectFrom("os_view_slots").select("view_id").execute()).toEqual([
      { view_id: `canonical:${view}` },
    ]);
  });

  it("quarantines a short legacy slug without an exact declaring app", async () => {
    const view = "view:short.main";
    await seedLegacySlot(view);
    await installApp("short-other");
    const get = lookup("views.state.get")!;
    expect(await get(principal, { view }, owner)).toMatchObject({ ok: true, result: { revision: 0, document: {} } });
    const app = await installApp("short");
    expect(await get(principal, { view }, app)).toMatchObject({ ok: true, result: { revision: 0, document: {} } });
  });

  it("quarantines ambiguous legacy state even when one app exactly matches the old ID", async () => {
    await seedLegacySlot();
    const first = await installApp(prefix);
    const second = await installApp(`${prefix}-other`);
    const get = lookup("views.state.get")!;
    expect(await get(principal, { view: longView("") }, first)).toMatchObject({ ok: true, result: { revision: 0, document: {} } });
    expect(await get(principal, { view: longView("-other") }, second)).toMatchObject({ ok: true, result: { revision: 0, document: {} } });
    await rm(join(home, "apps", prefix), { recursive: true });
    invalidateAppIndexCache();
    expect(await get(principal, { view: longView("-other") }, second)).toMatchObject({ ok: true, result: { revision: 0, document: {} } });
    expect(await get(principal, { view: longView("") }, owner)).toMatchObject({ result: { revision: 0, document: {} } });
  });

  it("lets the owner (sessions, tokens) reach any slot", async () => {
    expect(await lookup("views.state.patch")!(principal, { view: "studio", baseRevision: 0, document: { pane: "left" } }, owner)).toMatchObject({ ok: true });
    expect(await lookup("views.state.get")!(principal, { view: "view:other.main" })).toMatchObject({ ok: true });
  });

  // Fault: a Read-only token could change view settings.
  it("keeps view writes out of the Read-only bundle", () => {
    expect(requiredAppOsScope("views.state.patch", {})).toBe("views.state.write");
    const claims = { tid: "tok_aaaaaaaaaaaaaaaaaaaa", tname: "agent", sub: "default", cmp: null, scp: [...TOKEN_SCOPE_BUNDLES.read_only.scopes] } as unknown as ApiAccessClaims;
    expect(decideTokenCall({ claims, operation: "views.state.patch", scope: "views.state.write", runtimeSlot: "primary" }).allowed).toBe(false);
    expect(decideTokenCall({ claims, operation: "views.state.get", scope: "views.state", runtimeSlot: "primary" }).allowed).toBe(true);
  });
});
