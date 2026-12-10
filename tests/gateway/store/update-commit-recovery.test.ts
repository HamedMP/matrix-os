import { cpSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StoreError } from "../../../packages/contracts/src/store/index.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";
import { createAppDb, type AppDb } from "../../../packages/gateway/src/app-db.js";
import { createAppRegistry, hasAppCommit, type AppRegistry } from "../../../packages/gateway/src/app-db-registry.js";
import { installCommunityApp, reconcileInterruptedInstalls, replaceWithTrash, type StoreAppRegistry, type StoreCommitLookup } from "../../../packages/gateway/src/store/community-installer.js";

/**
 * Outcome: after any stop, the app on the computer and its tables in the owner database are the
 * same version.
 * Fault (ENG-764 Codex r4 P1-3): an install or update publishes the new files inside the
 * transaction that creates its tables, and removed its checkpoint right then. A gateway that
 * stopped before PostgreSQL committed left the new app on the old schema, with nothing to recover
 * from. The checkpoint now stays until the commit, and the start-up asks the database whether this
 * publication's commit marker exists.
 */
const V1_TABLES = { plants: { columns: { name: "text" } } };
const V2_TABLES = { plants: { columns: { name: "text", sown_on: "date" }, uniqueIndexes: ["name"] }, beds: { columns: { label: "text" } } };
const V1 = "11111111-2222-4333-8444-555555555555";
const V2 = "22222222-2222-4333-8444-555555555555";
const calendar = [{ id: "google_calendar", name: "Google Calendar", optional: false, actions: ["list_events"] }];

let root: string, homePath: string;
let db: AppDb;
let registry: AppRegistry;
let committed: StoreCommitLookup;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-commit-"));
  homePath = join(root, "home");
  await mkdir(homePath);
  const fixture = await createTestPGlite();
  const created = createAppDb({ dialect: fixture.dialect });
  db = created.db;
  await db.bootstrap();
  registry = createAppRegistry(db, created.kysely);
  committed = (slug, token) => hasAppCommit(created.kysely, slug, token);
});
afterEach(async () => { await db.destroy(); await rm(root, { recursive: true, force: true }); });

function release(version: "1.0.0" | "1.1.0", tables: StoreAppRegistry | null, jobId: string, update: boolean, extra: { commitLookupTimeoutMs?: number } = {}) {
  const v2 = version === "1.1.0";
  return installCommunityApp({
    homePath, jobId, skipped: [], tables, ...extra,
    manifest: { storage: { tables: v2 ? V2_TABLES : V1_TABLES } },
    files: [{ path: "index.html", bytes: Buffer.from(v2 ? "<html>v2</html>" : "<html>v1</html>") }],
    signed: { listingId: "pub1:garden", versionId: v2 ? V2 : V1, version, slug: "garden", name: "Garden", capabilities: v2 ? [] : calendar } as never,
    ...(update ? { replaceExisting: replaceWithTrash(homePath, "garden") } : {}),
  });
}
/** The home exactly as a gateway that stopped at this moment leaves it. */
const stopHere = (name: string) => { const copy = join(root, name); cpSync(homePath, copy, { recursive: true }); return copy; };
/** The registry of a gateway that stops after the publication and before PostgreSQL commits: the transaction is rolled back. */
function stopsBeforeCommit(onStop: () => void): StoreAppRegistry {
  return {
    register: (app, beforeCommit) => registry.register(app, async () => { await beforeCommit?.(); onStop(); throw new Error("gateway stopped"); }),
    // The test's own home keeps running past the stop; there the database is asked, as a live gateway does.
    hasCommit: (slug, token) => registry.hasCommit(slug, token),
  };
}
/** One that stops right after the commit, before anything else runs. */
function stopsAfterCommit(onStop: () => void): StoreAppRegistry {
  return { register: async (app, beforeCommit) => { await registry.register(app, beforeCommit); onStop(); } };
}
async function checkpoints(home: string): Promise<string[]> {
  try { return await readdir(join(home, "data/store-staging/checkpoints")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
}
const page = (home: string) => readFile(join(home, "apps/garden/index.html"), "utf8");
const installedVersion = async (home: string) => (JSON.parse(await readFile(join(home, "apps/garden/matrix.json"), "utf8")) as { version: string }).version;
const recordText = (home: string) => readFile(join(home, "data/store-installs/garden.json"), "utf8");
const grants = async (home: string) => (JSON.parse(await readFile(join(home, "system/app-capabilities.json"), "utf8")) as { apps: Record<string, unknown> }).apps;
const schema = async () => ({
  version: (await registry.get("garden"))?.version,
  tables: (await db.raw("SELECT tablename FROM pg_tables WHERE schemaname = 'garden' ORDER BY tablename")).rows.map(row => row.tablename),
  columns: (await db.raw("SELECT column_name FROM information_schema.columns WHERE table_schema = 'garden' AND table_name = 'plants' ORDER BY column_name")).rows.map(row => row.column_name),
});

describe.skipIf(process.platform !== "linux")("a stop between publishing an app and committing its tables (ENG-764 P1-3)", () => {
  it("an update that was visible but never committed is taken back at the next start: the old app on its own schema", async () => {
    await release("1.0.0", registry, "job-1", false);
    const before = { schema: await schema(), record: await recordText(homePath), grants: await grants(homePath) };
    let stopped = "";
    await expect(release("1.1.0", stopsBeforeCommit(() => { stopped = stopHere("stopped-before-commit"); }), "update-garden-1", true)).rejects.toThrow();
    // At the stop the new version is what the owner sees, and the database never got its tables.
    expect(await page(stopped)).toBe("<html>v2</html>");
    expect(await schema()).toEqual(before.schema);
    expect(await checkpoints(stopped)).toEqual(["garden.json"]);

    expect(await reconcileInterruptedInstalls(stopped, { committed })).toEqual({ restored: ["garden"], cleared: [], pending: [] });
    expect(await page(stopped)).toBe("<html>v1</html>");
    expect(await installedVersion(stopped)).toBe("1.0.0");
    expect(await recordText(stopped)).toBe(before.record);
    expect(await grants(stopped)).toEqual(before.grants);
    expect(await checkpoints(stopped)).toEqual([]);
    // A second start finds nothing to do.
    expect(await reconcileInterruptedInstalls(stopped, { committed })).toEqual({ restored: [], cleared: [], pending: [] });
    expect(await page(stopped)).toBe("<html>v1</html>");
  });

  it("an update that committed right before the stop is kept: the new app on the new schema", async () => {
    await release("1.0.0", registry, "job-1", false);
    let stopped = "";
    await release("1.1.0", stopsAfterCommit(() => { stopped = stopHere("stopped-after-commit"); }), "update-garden-1", true);
    expect(await schema()).toMatchObject({ version: "1.1.0", tables: ["beds", "plants"], columns: expect.arrayContaining(["sown_on"]) });
    // The checkpoint outlives the commit, so that this start can tell which side of it the stop was on.
    expect(await checkpoints(stopped)).toEqual(["garden.json"]);

    expect(await reconcileInterruptedInstalls(stopped, { committed })).toEqual({ restored: [], cleared: ["garden"], pending: [] });
    expect(await page(stopped)).toBe("<html>v2</html>");
    expect(await installedVersion(stopped)).toBe("1.1.0");
    expect(JSON.parse(await recordText(stopped))).toMatchObject({ versionId: V2, version: "1.1.0" });
    expect(await grants(stopped)).toEqual({});
    expect(await checkpoints(stopped)).toEqual([]);
    // The update that was not interrupted left no checkpoint.
    expect(await checkpoints(homePath)).toEqual([]);
  });

  it("a first install that never committed leaves no app, grant or record; one that committed stays", async () => {
    let stopped = "";
    await expect(release("1.0.0", stopsBeforeCommit(() => { stopped = stopHere("first-before-commit"); }), "job-1", false)).rejects.toThrow();
    expect(await page(stopped)).toBe("<html>v1</html>");
    expect(await schema()).toMatchObject({ version: undefined, tables: [] });
    expect((await reconcileInterruptedInstalls(stopped, { committed })).pending).toEqual([]);
    expect(await readdir(join(stopped, "apps"))).toEqual([]);
    expect(await grants(stopped)).toEqual({});
    await expect(recordText(stopped)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await checkpoints(stopped)).toEqual([]);

    let kept = "";
    await release("1.0.0", stopsAfterCommit(() => { kept = stopHere("first-after-commit"); }), "job-2", false);
    expect(await reconcileInterruptedInstalls(kept, { committed })).toEqual({ restored: [], cleared: ["garden"], pending: [] });
    expect(await page(kept)).toBe("<html>v1</html>");
    expect(await grants(kept)).toEqual({ garden: { services: { google_calendar: ["list_events"] } } });
  });

  it("while the database cannot answer, nothing is decided and nothing is published over it", async () => {
    await release("1.0.0", registry, "job-1", false);
    let stopped = "";
    await expect(release("1.1.0", stopsBeforeCommit(() => { stopped = stopHere("stopped-db-down"); }), "update-garden-1", true)).rejects.toThrow();
    const down: StoreCommitLookup = async () => { throw new StoreError("unavailable"); };
    // Unreachable, or a computer whose gateway was started without an owner database.
    for (const lookup of [down, null]) {
      expect(await reconcileInterruptedInstalls(stopped, { committed: lookup })).toEqual({ restored: [], cleared: [], pending: ["garden"] });
      expect(await page(stopped)).toBe("<html>v2</html>");
      expect(await checkpoints(stopped)).toEqual(["garden.json"]);
    }
    // Another update of the app waits for that decision: it would overwrite what recovery needs.
    homePath = stopped;
    await expect(release("1.1.0", registry, "update-garden-2", true)).rejects.toMatchObject({ code: "unavailable" });
    expect(await checkpoints(stopped)).toEqual(["garden.json"]);
    expect(await schema()).toMatchObject({ version: "1.0.0", tables: ["plants"] });
    // The database answers at a later start: not committed, so the old app comes back.
    expect(await reconcileInterruptedInstalls(stopped, { committed })).toEqual({ restored: ["garden"], cleared: [], pending: [] });
    expect(await page(stopped)).toBe("<html>v1</html>");
  });

  /**
   * Fault (Codex r6, r4 P1-3 still open): the running gateway read a rejected COMMIT as a rollback.
   * When PostgreSQL committed and the connection dropped before the acknowledgement, the old app
   * came back and the checkpoint was removed while the new schema stayed.
   */
  describe("a commit whose result did not reach the gateway", () => {
    /** PostgreSQL commits; the acknowledgement is lost with the connection. */
    const commitsThenDrops = (hasCommit?: StoreAppRegistry["hasCommit"]): StoreAppRegistry => ({
      register: async (app, beforeCommit) => { await registry.register(app, beforeCommit); throw new Error("Connection terminated unexpectedly"); },
      ...(hasCommit ? { hasCommit } : {}),
    });

    it("is read from the commit marker: a committed update stays, with its schema", async () => {
      await release("1.0.0", registry, "job-1", false);
      await release("1.1.0", commitsThenDrops((slug, token) => registry.hasCommit(slug, token)), "update-garden-1", true);
      expect(await page(homePath)).toBe("<html>v2</html>");
      expect(await installedVersion(homePath)).toBe("1.1.0");
      expect(JSON.parse(await recordText(homePath))).toMatchObject({ versionId: V2, version: "1.1.0" });
      expect(await schema()).toMatchObject({ version: "1.1.0", tables: ["beds", "plants"], columns: expect.arrayContaining(["sown_on"]) });
      expect(await checkpoints(homePath)).toEqual([]);
    });

    it("is a rollback only when the marker is absent: the old app comes back on its own schema", async () => {
      await release("1.0.0", registry, "job-1", false);
      const before = { schema: await schema(), record: await recordText(homePath) };
      const rolledBack: StoreAppRegistry = {
        register: (app, beforeCommit) => registry.register(app, async () => { await beforeCommit?.(); throw new Error("Connection terminated unexpectedly"); }),
        hasCommit: (slug, token) => registry.hasCommit(slug, token),
      };
      await expect(release("1.1.0", rolledBack, "update-garden-1", true)).rejects.toThrow();
      expect(await page(homePath)).toBe("<html>v1</html>");
      expect(await recordText(homePath)).toBe(before.record);
      expect(await schema()).toEqual(before.schema);
      expect(await checkpoints(homePath)).toEqual([]);
    });

    const down: StoreAppRegistry["hasCommit"] = async () => { throw new Error("connect ECONNREFUSED 10.0.0.5:5432"); };
    const silent: StoreAppRegistry["hasCommit"] = () => new Promise<boolean>(() => undefined);
    it.each([
      ["the database is unreachable", down],
      ["the answer never comes", silent],
      ["the registry cannot be asked", undefined],
    ])("stays undecided while %s: nothing is rolled back and the checkpoint is kept", async (_name, hasCommit) => {
      await release("1.0.0", registry, "job-1", false);
      await expect(release("1.1.0", commitsThenDrops(hasCommit), "update-garden-1", true, { commitLookupTimeoutMs: 50 })).rejects.toMatchObject({ code: "unavailable" });
      // The app and its committed schema are still the same version, and recovery can still decide.
      expect(await page(homePath)).toBe("<html>v2</html>");
      expect(await schema()).toMatchObject({ version: "1.1.0", tables: ["beds", "plants"] });
      expect(await checkpoints(homePath)).toEqual(["garden.json"]);
      // Another update waits for that decision.
      await expect(release("1.1.0", registry, "update-garden-2", true)).rejects.toMatchObject({ code: "unavailable" });
      // The next start asks the database, finds the marker and keeps the new app.
      expect(await reconcileInterruptedInstalls(homePath, { committed })).toEqual({ restored: [], cleared: ["garden"], pending: [] });
      expect(await page(homePath)).toBe("<html>v2</html>");
      expect(await checkpoints(homePath)).toEqual([]);
    });
  });

  it("the commit marker exists only once the registration committed", async () => {
    const token = "33333333-2222-4333-8444-555555555555";
    await expect(registry.register({ slug: "garden", name: "Garden", version: "1.0.0", tables: V1_TABLES, commitToken: token }, async () => {
      throw new Error("publication failed");
    })).rejects.toThrow("publication failed");
    expect(await committed("garden", token)).toBe(false);
    await registry.register({ slug: "garden", name: "Garden", version: "1.0.0", tables: V1_TABLES, commitToken: token });
    expect(await committed("garden", token)).toBe(true);
    expect(await committed("garden", "44444444-2222-4333-8444-555555555555")).toBe(false);
    expect(await committed("meadow", token)).toBe(false);
  });
});
