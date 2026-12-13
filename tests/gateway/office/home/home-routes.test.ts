import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono, type Context } from "hono";
import { Kysely, sql } from "kysely";
import {
  OFFICE_HOME_BASE_PATH, OFFICE_HOME_BRIDGE_PATH, OFFICE_HOME_MAX_PINNED, OFFICE_HOME_REPLY_MAX_BYTES, OfficeHomeListResponseSchema, OFFICE_HOME_ERROR_MESSAGES,
} from "../../../../packages/contracts/src/office-home";
import { createTestPGlite } from "../../../helpers/pglite-test-helper.js";
import { bootstrapOfficeHomeDatabase, type OfficeHomeDatabase } from "../../../../packages/gateway/src/office/home/database.js";
import { OfficeHomeRepository } from "../../../../packages/gateway/src/office/home/repository.js";
import { OfficeHomeService } from "../../../../packages/gateway/src/office/home/service.js";
import { createOfficeHomeBridgeRoutes, createOfficeHomeRoutes, type OfficeHomeRouteOptions } from "../../../../packages/gateway/src/office/home/routes.js";
import { createOfficeGate, officeHomeEnabled } from "../../../../packages/gateway/src/office/home/gate.js";
import { createOfficeThumbnailer } from "../../../../packages/gateway/src/office/home/thumbnail.js";

const OWNER = "user_owner";
let home: string;
let db: Kysely<OfficeHomeDatabase>;
let app: Hono;
let principal: string | null;
let enabled: boolean;
let allowed: Set<string>;
let gate: Promise<void> | null;

async function build(overrides: Partial<OfficeHomeRouteOptions> = {}) {
  const service = new OfficeHomeService({ homePath: home, repository: new OfficeHomeRepository(db) });
  const options: OfficeHomeRouteOptions = {
    service, homePath: home, ownerIds: [OWNER, "user_alias"],
    resolveOwner: (_c: Context) => principal,
    enabled: () => enabled,
    appAllowed: async (_home, slug) => { if (gate) await gate; return allowed.has(slug); },
    ...overrides,
  };
  app = new Hono();
  app.route(OFFICE_HOME_BASE_PATH, createOfficeHomeRoutes(options));
  app.route(OFFICE_HOME_BRIDGE_PATH, createOfficeHomeBridgeRoutes(options));
}

const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
const bridge = (body: unknown) => post(OFFICE_HOME_BRIDGE_PATH, body);

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "office-home-"));
  await mkdir(join(home, "docs"));
  await writeFile(join(home, "docs", "plan.docx"), "x");
  db = new Kysely<OfficeHomeDatabase>({ dialect: (await createTestPGlite()).dialect });
  await bootstrapOfficeHomeDatabase(db);
  principal = OWNER; enabled = true; allowed = new Set(["docs", "sheets"]); gate = null;
  await build();
});
afterEach(async () => { await db.destroy(); await rm(home, { recursive: true, force: true }); });

describe("/api/office/home", () => {
  // Fault: the happy path does not persist or list a touched file.
  it("touch then list returns the row with server counts and unknown counts as null", async () => {
    const touched = await post(`${OFFICE_HOME_BASE_PATH}/touch`, { app: "docs", path: "docs/plan.docx", edited: false });
    expect(touched.status).toBe(200);
    const listed = OfficeHomeListResponseSchema.parse(await (await post(`${OFFICE_HOME_BASE_PATH}/list`, { app: "docs", view: "recent" })).json());
    expect(listed.items.map((i) => [i.path, i.state])).toEqual([["docs/plan.docx", "ok"]]);
    expect(listed.counts).toEqual({ pinned: 0, shared: null, org: null, trash: null });
  });

  // Fault: a deleted file is listed as ok, or list writes the missing state.
  it("marks a gone file missing per response", async () => {
    await post(`${OFFICE_HOME_BASE_PATH}/import`, { app: "docs", entries: [{ path: "docs/gone.docx", openedAt: "2026-12-01T00:00:00.000Z" }] });
    const listed = OfficeHomeListResponseSchema.parse(await (await post(`${OFFICE_HOME_BASE_PATH}/list`, { app: "docs", view: "recent" })).json());
    expect(listed.items[0]?.state).toBe("missing");
  });

  // Fault: a home that cannot be reached answers 200 with every card missing, and 404 to a touch.
  it("answers 503 unavailable, not missing files, when the home cannot be reached", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect((await post(`${OFFICE_HOME_BASE_PATH}/touch`, { app: "docs", path: "docs/plan.docx", edited: false })).status).toBe(200);
    await rm(home, { recursive: true, force: true });
    const listed = await post(`${OFFICE_HOME_BASE_PATH}/list`, { app: "docs", view: "recent" });
    expect(listed.status).toBe(503);
    expect(await listed.json()).toEqual({ error: { code: "unavailable", message: OFFICE_HOME_ERROR_MESSAGES.unavailable } });
    expect((await post(`${OFFICE_HOME_BASE_PATH}/touch`, { app: "docs", path: "docs/plan.docx", edited: false })).status).toBe(503);
    expect((await bridge({ app: "docs", input: { kind: "home.touch", path: "docs/plan.docx", intent: "save" } })).status).toBe(503);
    warn.mockRestore();
  });

  // Fault: touch accepts a path outside the home or a file that does not exist.
  it("refuses touch on a missing or escaping path", async () => {
    expect((await post(`${OFFICE_HOME_BASE_PATH}/touch`, { app: "docs", path: "docs/nope.docx", edited: false })).status).toBe(404);
    expect((await post(`${OFFICE_HOME_BASE_PATH}/touch`, { app: "docs", path: "../x.docx", edited: false })).status).toBe(400);
  });

  // Fault: a route drops the touch intent, so a save or an anchor update is stored as an open (reorders Recent, credits nobody, adds a row).
  it("passes the touch intent through the REST and bridge routes", async () => {
    type Item = { path: string; lastOpenedAt: string; lastEditedBy: unknown };
    const anchor = { kind: "paragraph", index: 2, label: "Intro, paragraph 2" };
    await writeFile(join(home, "docs", "other.docx"), "x");
    await writeFile(join(home, "docs", "third.docx"), "x");
    const { item: opened } = await (await post(`${OFFICE_HOME_BASE_PATH}/touch`, { app: "docs", path: "docs/plan.docx", edited: false })).json() as { item: Item };
    await new Promise((resolve) => setTimeout(resolve, 5));
    await post(`${OFFICE_HOME_BASE_PATH}/touch`, { app: "docs", path: "docs/other.docx", edited: false });
    const saved = await bridge({ app: "docs", input: { kind: "home.touch", path: "docs/plan.docx", intent: "save" } });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { item: Item }).item).toMatchObject({ lastOpenedAt: opened.lastOpenedAt, lastEditedBy: { kind: "owner", label: "You" } });
    const left = await post(`${OFFICE_HOME_BASE_PATH}/touch`, { app: "docs", path: "docs/plan.docx", intent: "anchor", anchor });
    expect(((await left.json()) as { item: Item & { anchor: unknown } }).item).toMatchObject({ anchor, lastOpenedAt: opened.lastOpenedAt });
    expect((await post(`${OFFICE_HOME_BASE_PATH}/touch`, { app: "docs", path: "docs/third.docx", intent: "anchor", anchor })).status).toBe(404);
    expect((await bridge({ app: "docs", input: { kind: "home.touch", path: "docs/plan.docx", intent: "anchor" } })).status).toBe(400);
    const listed = OfficeHomeListResponseSchema.parse(await (await post(`${OFFICE_HOME_BASE_PATH}/list`, { app: "docs", view: "recent" })).json());
    expect(listed.items.map((i) => i.path)).toEqual(["docs/other.docx", "docs/plan.docx"]);
  });

  // Fault: a member or peer reads the owner's rows.
  it("answers 403 to a non-owner and to a missing principal", async () => {
    principal = "intruder";
    expect((await post(`${OFFICE_HOME_BASE_PATH}/list`, { app: "docs", view: "recent" })).status).toBe(403);
    await build({ resolveOwner: () => { throw new Error("no principal"); } });
    expect((await post(`${OFFICE_HOME_BASE_PATH}/list`, { app: "docs", view: "recent" })).status).toBe(403);
  });

  // Fault: an owner alias sees a different set of rows than the primary identity.
  it("keeps rows under the first owner identity for every alias", async () => {
    await post(`${OFFICE_HOME_BASE_PATH}/touch`, { app: "docs", path: "docs/plan.docx", edited: false });
    principal = "user_alias";
    const listed = OfficeHomeListResponseSchema.parse(await (await post(`${OFFICE_HOME_BASE_PATH}/list`, { app: "docs", view: "recent" })).json());
    expect(listed.items).toHaveLength(1);
  });

  // Fault: oversized bodies are buffered and parsed.
  it("answers 413 to an oversized body", async () => {
    const response = await post(`${OFFICE_HOME_BASE_PATH}/touch`, { app: "docs", path: "docs/plan.docx", edited: false, pad: "x".repeat(70_000) });
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: { code: "too_large", message: OFFICE_HOME_ERROR_MESSAGES.too_large } });
  });

  // Fault: the kill switch leaves the routes serving.
  it("answers unavailable when the gate is off or no database is configured", async () => {
    enabled = false;
    expect((await post(`${OFFICE_HOME_BASE_PATH}/list`, { app: "docs", view: "recent" })).status).toBe(503);
    enabled = true;
    await build({ service: null });
    expect((await post(`${OFFICE_HOME_BASE_PATH}/list`, { app: "docs", view: "recent" })).status).toBe(503);
  });

  // Fault: a forged cursor silently returns the first page.
  it("answers invalid_request to a cursor that decodes to a bad keyset", async () => {
    const forged = Buffer.from(JSON.stringify(["yesterday", "not-a-uuid"])).toString("base64url");
    const response = await post(`${OFFICE_HOME_BASE_PATH}/list`, { app: "docs", view: "recent", cursor: forged });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("invalid_request");
  });

  // Fault: Shared/Org/Trash claim an empty success before their sources exist.
  it("answers unavailable for views whose source does not exist yet", async () => {
    expect((await post(`${OFFICE_HOME_BASE_PATH}/list`, { app: "docs", view: "shared" })).status).toBe(503);
  });

  // Fault (Codex r9 P1 4): a schema-valid page of long, escape-heavy paths serialized past the 262,144-byte
  // reply cap of both bridge adapters, so that Recent list failed on every retry.
  it.each(["recent", "pinned"] as const)("keeps every %s page under the bridge reply cap and pages through every row once", async (view) => {
    // Valid paths of 4,096 characters that take six bytes each once JSON-escaped.
    const dirs = Array.from({ length: 20 }, () => "\u0001".repeat(200)).join("/");
    const entries = Array.from({ length: 30 }, (_, i) => {
      const tail = `-${String(i).padStart(2, "0")}.docx`;
      return { path: `${dirs}/${"\u0001".repeat(4096 - dirs.length - 1 - tail.length)}${tail}`, openedAt: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString() };
    });
    expect(entries.every((entry) => entry.path.length === 4096)).toBe(true);
    // Straight into the table: one import request cannot carry this many bytes.
    expect(await new OfficeHomeRepository(db).import(OWNER, "docs", entries)).toBe(30);
    await sql`UPDATE office_home_items SET pinned_at = last_opened_at`.execute(db);
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 40; page++) {
      const response = await bridge({ app: "docs", input: { kind: "home.list", view, limit: 50, ...(cursor ? { cursor } : {}) } });
      expect(response.status).toBe(200);
      const text = await response.text();
      sizes.push(Buffer.byteLength(text));
      const reply = OfficeHomeListResponseSchema.parse(JSON.parse(text));
      expect(reply.items.length).toBeGreaterThan(0);
      seen.push(...reply.items.map((item) => item.path));
      if (!reply.nextCursor) break;
      cursor = reply.nextCursor;
    }
    expect(Math.max(...sizes)).toBeLessThan(OFFICE_HOME_REPLY_MAX_BYTES);
    expect(sizes.length).toBeGreaterThan(1);
    // Newest first, each row exactly once.
    expect(seen).toEqual(entries.map((entry) => entry.path).reverse());
  });

  // Fault: a pin past the pin cap is reported as "changed elsewhere" (409) or as a server fault, so the home offers a retry that can never work.
  it("maps a pin past the pin cap to 422 limit with a generic body", async () => {
    const repository = new OfficeHomeRepository(db);
    const entries = Array.from({ length: OFFICE_HOME_MAX_PINNED + 1 }, (_, i) => ({ path: `docs/pin-${i}.docx`, openedAt: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString() }));
    for (let i = 0; i < entries.length; i += 100) await repository.import(OWNER, "docs", entries.slice(i, i + 100));
    await sql`UPDATE office_home_items SET pinned_at = last_opened_at WHERE path <> 'docs/pin-0.docx'`.execute(db);
    const row = await db.selectFrom("office_home_items").select(["id", "revision"]).where("path", "=", "docs/pin-0.docx").executeTakeFirstOrThrow();
    const refused = await post(`${OFFICE_HOME_BASE_PATH}/pin`, { app: "docs", id: row.id, pinned: true, baseRevision: Number(row.revision) });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({ error: { code: "limit", message: OFFICE_HOME_ERROR_MESSAGES.limit } });
    const viaBridge = await bridge({ app: "docs", input: { kind: "home.pin", id: row.id, pinned: true, baseRevision: Number(row.revision) } });
    expect(viaBridge.status).toBe(422);
  });

  // Fault (Codex r9 P1 5): Show more pinned appended a page read after a pin swap, and the count still matched.
  it("carries one pinsVersion on every view and page, and a new one after a pin swap that keeps the count", async () => {
    await writeFile(join(home, "docs", "other.docx"), "x");
    type Item = { id: string; revision: number };
    const open = async (path: string) => ((await (await post(`${OFFICE_HOME_BASE_PATH}/touch`, { app: "docs", path, edited: false })).json()) as { item: Item }).item;
    const pin = async (item: Item, pinned: boolean) => ((await (await bridge({ app: "docs", input: { kind: "home.pin", id: item.id, pinned, baseRevision: item.revision } })).json()) as { item: Item }).item;
    const list = async (input: Record<string, unknown>) => OfficeHomeListResponseSchema.parse(await (await bridge({ app: "docs", input: { kind: "home.list", ...input } })).json());
    const [a, b] = [await open("docs/plan.docx"), await open("docs/other.docx")];
    const pinnedA = await pin(a, true);
    const first = await list({ view: "recent", limit: 1 });
    expect(first.nextCursor).not.toBeNull();
    const before = first.pinsVersion;
    expect((await list({ view: "recent", limit: 1, cursor: first.nextCursor })).pinsVersion).toBe(before);
    expect((await list({ view: "pinned" })).pinsVersion).toBe(before);
    const rest = OfficeHomeListResponseSchema.parse(await (await post(`${OFFICE_HOME_BASE_PATH}/list`, { app: "docs", view: "pinned" })).json());
    expect(rest.pinsVersion).toBe(before);
    await pin(pinnedA, false);
    await pin(b, true);
    const after = await list({ view: "pinned" });
    expect(after.counts.pinned).toBe(rest.counts.pinned);
    expect(after.pinsVersion).not.toBe(before);
    expect((await list({ view: "recent", limit: 1, cursor: first.nextCursor })).pinsVersion).toBe(after.pinsVersion);
  });

  // Fault (Codex r10 P1 2): the page and the pin version were two queries, so a pin swap between them
  // paired the old rows with the new version and the client took the stale page as current.
  it("reads a page and its pin version in one statement, so a swap beside it never pairs old rows with a new version", async () => {
    await writeFile(join(home, "docs", "other.docx"), "x");
    let statements = 0;
    const repository = new OfficeHomeRepository(db.withPlugin({
      transformQuery: ({ node }) => node,
      transformResult: async ({ result }) => { statements++; return result; },
    }));
    const service = new OfficeHomeService({ homePath: home, repository });
    const a = await service.touch(OWNER, { app: "docs", path: "docs/plan.docx", source: "matrix_home" });
    const b = await service.touch(OWNER, { app: "docs", path: "docs/other.docx", source: "matrix_home" });
    await service.pin(OWNER, { app: "docs", id: a.id, pinned: true, baseRevision: a.revision });
    const before = (await repository.pinState(OWNER, "docs")).version;
    // A reader that asks for the pin state on its own gets it after another window swapped A for B.
    const pinState = repository.pinState.bind(repository);
    vi.spyOn(repository, "pinState").mockImplementation(async (...args) => {
      await sql`UPDATE office_home_items SET pinned_at = CASE WHEN id = ${b.id} THEN now() END`.execute(db);
      return pinState(...args);
    });
    statements = 0;
    const reply = await service.list(OWNER, { app: "docs", view: "pinned", limit: 24 });
    expect(reply.items.map((item) => item.id)).toEqual([a.id]);
    expect(reply).toMatchObject({ pinsVersion: before, counts: { pinned: 1 } });
    expect(statements).toBe(1);
    // An empty page still carries the pin state.
    vi.restoreAllMocks();
    const empty = await service.list(OWNER, { app: "sheets", view: "recent", limit: 24 });
    expect(empty).toMatchObject({ items: [], nextCursor: null, counts: { pinned: 0 }, pinsVersion: (await repository.pinState(OWNER, "sheets")).version });
  });

  // Fault: a stale pin is accepted over the REST route.
  it("maps a stale pin to 409 with a generic body", async () => {
    const { item } = await (await post(`${OFFICE_HOME_BASE_PATH}/touch`, { app: "docs", path: "docs/plan.docx", edited: false })).json() as { item: { id: string; revision: number } };
    expect((await post(`${OFFICE_HOME_BASE_PATH}/pin`, { app: "docs", id: item.id, pinned: true, baseRevision: item.revision })).status).toBe(200);
    const stale = await post(`${OFFICE_HOME_BASE_PATH}/pin`, { app: "docs", id: item.id, pinned: false, baseRevision: item.revision });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: { code: "conflict", message: OFFICE_HOME_ERROR_MESSAGES.conflict } });
  });
});

describe("/api/bridge/office", () => {
  // Fault (Codex r10 P1 1): a window told `unavailable` for a removal that then committed asked again and
  // heard `not_found`, so it could not offer the Undo of a removal that did happen.
  it("answers a removal asked again under its operation id with the committed revision", async () => {
    const { item } = await (await bridge({ app: "docs", input: { kind: "home.touch", path: "docs/plan.docx" } })).json() as { item: { id: string; revision: number } };
    const remove = { kind: "home.remove", id: item.id, baseRevision: item.revision, opId: "7f1f0c0e-6f0a-4f43-9d55-0a4f8f8b6c11" };
    const committed = await bridge({ app: "docs", input: remove });
    expect(await committed.json()).toEqual({ removed: true, revision: item.revision + 1 });
    const again = await bridge({ app: "docs", input: remove });
    expect([again.status, await again.json()]).toEqual([200, { removed: true, revision: item.revision + 1 }]);
    const rest = await post(`${OFFICE_HOME_BASE_PATH}/remove`, { app: "docs", id: item.id, baseRevision: item.revision, opId: remove.opId });
    expect([rest.status, await rest.json()]).toEqual([200, { removed: true, revision: item.revision + 1 }]);
    expect((await bridge({ app: "docs", input: { ...remove, opId: undefined } })).status).toBe(404);
    expect((await bridge({ app: "docs", input: { ...remove, opId: "not-an-id" } })).status).toBe(400);
    // The Undo of the confirmed removal still works at that revision.
    expect((await bridge({ app: "docs", input: { kind: "home.restore", id: item.id, baseRevision: item.revision + 1 } })).status).toBe(200);
  });

  // Fault: the bridge does not reach the same rows the REST route serves.
  it("lists through the bridge with the bound app", async () => {
    expect((await bridge({ app: "docs", input: { kind: "home.touch", path: "docs/plan.docx", edited: true } })).status).toBe(200);
    const listed = OfficeHomeListResponseSchema.parse(await (await bridge({ app: "docs", input: { kind: "home.list", view: "recent" } })).json());
    expect(listed.items[0]?.lastEditedBy).toEqual({ kind: "owner", label: "You" });
    const sheets = OfficeHomeListResponseSchema.parse(await (await bridge({ app: "sheets", input: { kind: "home.list", view: "recent" } })).json());
    expect(sheets.items).toHaveLength(0);
  });

  // Fault: an app other than Docs/Sheets, or one without the files permission, gets in.
  it("forbids other apps and apps without file access", async () => {
    expect((await bridge({ app: "mail", input: { kind: "home.list", view: "recent" } })).status).toBe(403);
    allowed = new Set(["sheets"]);
    expect((await bridge({ app: "docs", input: { kind: "home.list", view: "recent" } })).status).toBe(403);
  });

  // Fault: Calendar cannot learn the flag, or uses the flag kind to reach home rows.
  it("answers home.enabled to Calendar and Mail, and nothing else to them", async () => {
    allowed = new Set();
    expect(await (await bridge({ app: "calendar", input: { kind: "home.enabled" } })).json()).toEqual({ enabled: true });
    expect((await bridge({ app: "mail", input: { kind: "home.enabled" } })).status).toBe(200);
    expect((await bridge({ app: "calendar", input: { kind: "home.list", view: "recent" } })).status).toBe(403);
    enabled = false;
    const off = await bridge({ app: "calendar", input: { kind: "home.enabled" } });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ enabled: false });
  });

  // Fault (Codex r8 P1 7): an explicit flag-off answer looked like a gateway outage, so apps could not
  // tell "off" from a transient failure. Only home.enabled learns the decision; everything else stays 503.
  it("answers an explicit off to home.enabled when the gate is off and refuses every other kind", async () => {
    enabled = false;
    const off = await bridge({ app: "docs", input: { kind: "home.enabled" } });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ enabled: false });
    expect((await bridge({ app: "docs", input: { kind: "home.list", view: "recent" } })).status).toBe(503);
    principal = "intruder";
    expect((await bridge({ app: "docs", input: { kind: "home.enabled" } })).status).toBe(403);
  });

  // Fault (Codex r9 P1 2): a failed flag lookup answered `{ enabled: false }`, which the apps take as an
  // explicit off and drop their cached Home for.
  it("answers unavailable on every route, home.enabled included, when the flag lookup fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const failing of [
      createOfficeGate(() => ({ isEnabled: async () => { throw new Error("flag source down"); } }), { MATRIX_FLAGS: "all" }),
      () => { throw new Error("gate crashed"); },
    ]) {
      await build({ enabled: failing });
      for (const response of [
        await bridge({ app: "docs", input: { kind: "home.enabled" } }),
        await bridge({ app: "calendar", input: { kind: "home.enabled" } }),
        await bridge({ app: "docs", input: { kind: "home.list", view: "recent" } }),
        await post(`${OFFICE_HOME_BASE_PATH}/list`, { app: "docs", view: "recent" }),
      ]) {
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: { code: "unavailable", message: OFFICE_HOME_ERROR_MESSAGES.unavailable } });
      }
    }
    warn.mockRestore();
  });

  // Fault (Codex r9 P1 2): with the Home database down, the kill switch or flag-off decision was hidden
  // behind a 503, so the apps kept a Home the owner had switched off.
  it("tells the owner the gate is off even when the Home service or home path is missing", async () => {
    for (const missing of [{ service: null }, { homePath: null }]) {
      await build({ ...missing, enabled: createOfficeGate(() => ({ isEnabled: async () => true }), { MATRIX_OFFICE_HOME: "off" }) });
      const killed = await bridge({ app: "docs", input: { kind: "home.enabled" } });
      expect([killed.status, await killed.json()]).toEqual([200, { enabled: false }]);
      await build({ ...missing, enabled: createOfficeGate(() => ({ isEnabled: async () => false }), {}) });
      const off = await bridge({ app: "calendar", input: { kind: "home.enabled" } });
      expect([off.status, await off.json()]).toEqual([200, { enabled: false }]);
      // Nothing else is served, the REST routes stay unavailable, and only the owner learns the decision.
      expect((await bridge({ app: "docs", input: { kind: "home.list", view: "recent" } })).status).toBe(503);
      expect((await post(`${OFFICE_HOME_BASE_PATH}/list`, { app: "docs", view: "recent" })).status).toBe(503);
      principal = "intruder";
      expect((await bridge({ app: "docs", input: { kind: "home.enabled" } })).status).toBe(403);
      principal = OWNER;
      // On, with nothing to serve from: neither on nor off can be said.
      await build({ ...missing, enabled: createOfficeGate(() => ({ isEnabled: async () => true }), {}) });
      expect((await bridge({ app: "docs", input: { kind: "home.enabled" } })).status).toBe(503);
    }
  });

  // Fault: an app names another app inside its input.
  it("refuses an input that names an app", async () => {
    expect((await bridge({ app: "docs", input: { kind: "home.list", view: "recent", app: "sheets" } })).status).toBe(400);
  });

  // Fault: one app can hold unbounded concurrent bridge requests.
  it("answers unavailable to a fifth in-flight request for one app", async () => {
    let release!: () => void;
    gate = new Promise<void>((resolve) => { release = resolve; });
    const held = Array.from({ length: 4 }, () => bridge({ app: "docs", input: { kind: "home.list", view: "recent" } }));
    await new Promise((r) => setTimeout(r, 20));
    const fifth = await bridge({ app: "docs", input: { kind: "home.list", view: "recent" } });
    expect(fifth.status).toBe(503);
    const other = bridge({ app: "sheets", input: { kind: "home.list", view: "recent" } });
    release();
    expect((await Promise.all(held)).map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect((await other).status).toBe(200);
    expect((await bridge({ app: "docs", input: { kind: "home.list", view: "recent" } })).status).toBe(200);
  });

  it.each([
    [{ kind: "thumbnail", path: "docs/plan.docx" }, 5_000],
    [{ kind: "home.list", view: "recent" }, 10_000],
    // Codex r8 P1 #2: the mutations had no deadline, so four held pins kept Home unavailable.
    [{ kind: "home.pin", id: "7f1f0c0e-6f0a-4f43-9d55-0a4f8f8b6c11", pinned: true, baseRevision: 1 }, 10_000],
    [{ kind: "home.remove", id: "7f1f0c0e-6f0a-4f43-9d55-0a4f8f8b6c11", baseRevision: 1 }, 10_000],
    [{ kind: "home.restore", id: "7f1f0c0e-6f0a-4f43-9d55-0a4f8f8b6c11", baseRevision: 1 }, 10_000],
    [{ kind: "home.touch", path: "docs/plan.docx" }, 10_000],
    [{ kind: "home.import", entries: [{ path: "docs/plan.docx", openedAt: "2026-12-01T00:00:00.000Z" }] }, 10_000],
  ])("releases bridge slots for %j when manifest admission outlives the deadline", async (input, budget) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const manifest = Promise.withResolvers<boolean>();
    const entered = Promise.withResolvers<void>();
    const appAllowed = vi.fn(() => manifest.promise);
    appAllowed.mockImplementation(() => {
      if (appAllowed.mock.calls.length === 4) entered.resolve();
      return manifest.promise;
    });
    await build({ appAllowed });
    const statuses: number[] = [];
    const held = Array.from({ length: 4 }, () => bridge({ app: "docs", input })
      .then((response) => statuses.push(response.status)));
    try {
      await entered.promise;
      await vi.advanceTimersByTimeAsync(budget + 1);
      expect(statuses).toEqual([503, 503, 503, 503]);
      appAllowed.mockResolvedValueOnce(true);
      expect((await bridge({ app: "docs", input: { kind: "home.list", view: "recent" } })).status).toBe(200);
    } finally {
      manifest.resolve(true);
      await Promise.all(held);
      vi.useRealTimers();
    }
  });

  // Fault (Codex r8 P1 #2): a write stalled in storage holds its slot, or commits after its caller was told it failed.
  it("charges manifest admission against a write's budget and stops the write at the same deadline", async () => {
    const item = (await (await post(`${OFFICE_HOME_BASE_PATH}/touch`, { app: "docs", path: "docs/plan.docx", edited: false })).json()).item;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const manifest = Promise.withResolvers<boolean>();
    const admitted = Promise.withResolvers<void>();
    const writing = Promise.withResolvers<{ remainingMs(): number } | undefined>();
    const storage = Promise.withResolvers<never>();
    const repository = new OfficeHomeRepository(db);
    vi.spyOn(repository, "pin").mockImplementation((...args) => { writing.resolve(args[5]); return storage.promise; });
    await build({
      service: new OfficeHomeService({ homePath: home, repository }),
      appAllowed: () => { admitted.resolve(); return manifest.promise; },
    });
    let status: number | undefined;
    const response = bridge({ app: "docs", input: { kind: "home.pin", id: item.id, pinned: true, baseRevision: item.revision } })
      .then((reply) => { status = reply.status; });
    try {
      await admitted.promise;
      await vi.advanceTimersByTimeAsync(8_000);
      manifest.resolve(true);
      const budget = await writing.promise;
      expect(budget?.remainingMs()).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(2_001);
      expect(status).toBe(503);
      expect(budget?.remainingMs()).toBe(0);
    } finally {
      manifest.resolve(true);
      storage.reject(new Error("storage stopped"));
      vi.useRealTimers();
      await response;
    }
  });

  it("charges manifest admission against the list query's budget", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const manifest = Promise.withResolvers<boolean>();
    const admitted = Promise.withResolvers<void>();
    const queried = Promise.withResolvers<void>();
    const query = Promise.withResolvers<void>();
    const repository = new OfficeHomeRepository(db);
    vi.spyOn(repository, "page").mockImplementation(async () => {
      queried.resolve();
      await query.promise;
      return { records: [], last: null, hasMore: false, pins: { count: 0, version: "0:0" } };
    });
    await build({
      service: new OfficeHomeService({ homePath: home, repository }),
      appAllowed: () => { admitted.resolve(); return manifest.promise; },
    });
    let status: number | undefined;
    const response = bridge({ app: "docs", input: { kind: "home.list", view: "recent" } })
      .then((reply) => { status = reply.status; });
    try {
      await admitted.promise;
      await vi.advanceTimersByTimeAsync(8_000);
      manifest.resolve(true);
      await queried.promise;
      await vi.advanceTimersByTimeAsync(2_001);
      expect(status).toBe(503);
    } finally {
      manifest.resolve(true);
      query.resolve();
      vi.useRealTimers();
      await response;
    }
  });

  it("charges manifest admission against the thumbnail engine's budget", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const manifest = Promise.withResolvers<boolean>();
    const entered = Promise.withResolvers<void>();
    const engineStarted = Promise.withResolvers<void>();
    const engineResult = Promise.withResolvers<never>();
    const thumbnail = createOfficeThumbnailer({ homePath: home, engine: {
      run: () => { engineStarted.resolve(); return engineResult.promise; },
      close: async () => undefined,
    } });
    await build({
      service: new OfficeHomeService({ homePath: home, repository: new OfficeHomeRepository(db), thumbnail }),
      appAllowed: () => { entered.resolve(); return manifest.promise; },
    });
    let status: number | undefined;
    const request = bridge({ app: "docs", input: { kind: "thumbnail", path: "docs/plan.docx" } })
      .then((response) => { status = response.status; });
    try {
      await entered.promise;
      await vi.advanceTimersByTimeAsync(4_000);
      manifest.resolve(true);
      await engineStarted.promise;
      await vi.advanceTimersByTimeAsync(1_001);
      expect(status).toBe(503);
    } finally {
      manifest.resolve(true);
      engineResult.reject(new Error("engine stopped"));
      await request;
      vi.useRealTimers();
    }
  });

  // Fault: malformed JSON leaks a parser message.
  it("answers a generic invalid_request to malformed JSON", async () => {
    const response = await bridge("{nope");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: { code: "invalid_request", message: OFFICE_HOME_ERROR_MESSAGES.invalid_request } });
  });
});

describe("officeHomeEnabled (swarm-stub of WS-2 featureGate)", () => {
  // Fault: the flag defaults on, a child turns on without its parent, or the kill switch does not win.
  it("is off by default, on only with its parent chain, and the kill switch wins", () => {
    expect(officeHomeEnabled({})).toBe(false);
    expect(officeHomeEnabled({ MATRIX_FLAGS: "studio_v2" })).toBe(false);
    expect(officeHomeEnabled({ MATRIX_FLAGS: "studio_v2_office" })).toBe(false);
    expect(officeHomeEnabled({ MATRIX_FLAGS: "studio_v2, studio_v2_office" })).toBe(true);
    expect(officeHomeEnabled({ MATRIX_FLAGS: "all" })).toBe(true);
    expect(officeHomeEnabled({ MATRIX_FLAGS: "all,-studio_v2_office" })).toBe(false);
    expect(officeHomeEnabled({ MATRIX_FLAGS: "all", MATRIX_OFFICE_HOME: "off" })).toBe(false);
    expect(officeHomeEnabled({ MATRIX_FLAGS: "all", MATRIX_OFFICE_HOME: "0" })).toBe(false);
    expect(officeHomeEnabled({ MATRIX_FLAGS: "all", MATRIX_OFFICE_HOME: " False " })).toBe(false);
    expect(officeHomeEnabled({ MATRIX_FLAGS: "all", MATRIX_OFFICE_HOME: "1" })).toBe(true);
  });
});
