import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { KyselyPGlite } from "kysely-pglite";
import { createAppDb, type AppDb } from "../../packages/gateway/src/app-db.js";
import { AppCatalogStateRepository } from "../../packages/gateway/src/app-manager/catalog-state-repository.js";
import { registerAppRuntimeRoutes } from "../../packages/gateway/src/server/app-runtime-routes.js";

describe("owner app open recording at launch", () => {
  let homePath: string;
  let db: AppDb;
  let repository: AppCatalogStateRepository;
  let record: (slug: string) => Promise<void>;
  let pending: Array<Promise<unknown>>;
  let app: Hono;
  let shutdown: () => Promise<void>;

  beforeEach(async () => {
    homePath = await mkdtemp(join(tmpdir(), "app-open-recording-"));
    const dir = join(homePath, "apps", "notes");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "index.html"), "<html></html>");
    await writeFile(join(dir, "matrix.json"), JSON.stringify({ name: "Notes", slug: "notes", scope: "personal",
      runtime: "static", version: "1.0.0", runtimeVersion: "^1.0.0", listingTrust: "first_party" }));
    const created = createAppDb({ dialect: (await KyselyPGlite.create()).dialect });
    db = created.db;
    await db.bootstrap();
    repository = new AppCatalogStateRepository(created.kysely);
    await repository.bootstrap();
    pending = [];
    record = (slug) => repository.recordOpen(slug);
    app = new Hono();
    const manager = registerAppRuntimeRoutes(app, {
      homePath, appSessionMasterSecret: "synthetic-app-session-master-secret", devAppAuthBypass: false,
      publicHost: "localhost", onAppError: () => {}, recordOwnerOpen: (slug) => {
        const write = record(slug);
        pending.push(write.catch(() => undefined));
        return write;
      },
    });
    shutdown = () => manager.shutdownAll();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await shutdown();
    await db.destroy();
    await rm(homePath, { recursive: true, force: true });
  });

  /** Settles every fire-and-forget write so counts are exact, not eventually equal. */
  async function opens(): Promise<number> {
    await Promise.all(pending);
    return (await repository.ownerActivity(7)).byApp.get("notes")?.opens ?? 0;
  }
  const post = (suffix: string, body = "{}") => app.request(`/api/apps/notes/${suffix}`, {
    method: "POST", headers: { "content-type": "application/json" }, body,
  });

  it("counts each web shell session open, but not a cookie refresh", async () => {
    for (let index = 0; index < 3; index += 1) expect((await post("session")).status).toBe(200);
    expect((await post("session", "")).status).toBe(200);
    expect((await post("session", JSON.stringify({ reason: "refresh" }))).status).toBe(200);
    expect(await opens()).toBe(4);
  });

  it("counts a session-token launch once, when the token is consumed, not when it is minted", async () => {
    const minted = await post("session-token");
    const { launchUrl } = await minted.json() as { launchUrl: string };
    expect((await post("session-token")).status).toBe(200);
    expect(await opens()).toBe(0);
    expect((await app.request(launchUrl)).status).toBe(302);
    expect((await app.request(launchUrl)).status).toBe(401);
    expect(await opens()).toBe(1);
  });

  it("never blocks a launch when recording fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    record = async () => { throw new Error("database down"); };
    expect((await post("session")).status).toBe(200);
    const { launchUrl } = await (await post("session-token")).json() as { launchUrl: string };
    expect((await app.request(launchUrl)).status).toBe(302);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith("[app-runtime] owner app open was not recorded", "Error"));
  });

  it("does not count a refused launch", async () => {
    expect((await app.request("/api/apps/ghost/session", { method: "POST", body: "{}" })).status).toBe(404);
    expect(await opens()).toBe(0);
  });
});
