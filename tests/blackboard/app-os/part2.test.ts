// Spec 2797 → Data layer → Operations to add (B2: projects, worktrees, files,
// routines, integrations, memory, app tables, computers, runs, pull requests,
// store, app permissions, organization apps, views). Faults caught: a declared
// shape that differs from what the backing module really returns, an input
// that accepts unknown keys or a path outside home, a read that ignores the
// view's declared scopes or its `apps` list, a native field such as an
// absolute folder or a routine's prompt leaking into a row, another owner's
// project being read, a write slipping in as a source, and a backing error
// reaching the client with its detail.
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import {
  APP_OS_OPERATIONS,
  APP_OS_PART2_OPERATIONS,
  APP_OS_SCOPES,
  APP_OS_WRITE_OPERATIONS,
  requiredAppOsScope,
  type AppOsOperationName,
} from "@matrix-os/contracts/app-os";
import { parseShape, valueMatchesShape } from "@matrix-os/contracts/blackboard";
import { createAppDb, type AppDb } from "../../../packages/gateway/src/app-db.js";
import { createQueryEngine } from "../../../packages/gateway/src/app-db-query.js";
import { createBlackboardOps, type BlackboardOpsDeps } from "../../../packages/gateway/src/blackboard/ops/index.js";
import { filesFromHome } from "../../../packages/gateway/src/blackboard/ops/files.js";
import { projectsFromHome } from "../../../packages/gateway/src/blackboard/ops/projects.js";
import { appPermissionsFromHome } from "../../../packages/gateway/src/blackboard/ops/store.js";
import { ctx, harness, OTHER, OWNER, viewUsing, type Harness } from "./setup.js";

const PART2 = Object.keys(APP_OS_PART2_OPERATIONS) as AppOsOperationName[];
const NOW = "2026-12-16T10:00:00.000Z";

function shapeOf(name: AppOsOperationName) {
  const shape = APP_OS_OPERATIONS[name].shape;
  if (!shape) throw new Error(`${name} declares no shape`);
  return parseShape(shape);
}

function result(reply: { ok: true; result: unknown } | { ok: false; error: { code: string } }): unknown {
  if (!reply.ok) throw new Error(`expected ok, got ${reply.error.code}`);
  return reply.result;
}

function code(reply: { ok: boolean; error?: { code: string } }): string | null {
  return reply.ok ? null : reply.error!.code;
}

describe("App OS operations, part 2: contracts", () => {
  it("registers every part 2 operation with the scope and kind the spec names", () => {
    const scopes = Object.fromEntries(PART2.map((name) => [name, APP_OS_OPERATIONS[name].scope]));
    expect(scopes).toEqual({
      "projects.list": null, "worktrees.list": null, "worktrees.diff": "chats.read",
      "files.list": "files.read", "files.read": "files.read", "routines.list": null, "integrations.query": null,
      "memory.search": "memory.read", "db.find": null, "db.count": null, "db.insert": null, "db.update": null, "db.delete": null,
      "computers.list": null, "computers.events": null, "runs.get": null, "runs.events": null,
      "runs.decide": "chats.approve", "runs.pause": "agents.run", "prs.get": "chats.read",
      "store.search": null, "store.get": null, "store.install": "apps.write", "apps.permissions": null,
      "org.apps.list": null, "blackboard.views.get": "blackboard.write", "blackboard.views.patch": "blackboard.write",
    });
    for (const name of ["computers.events", "runs.events"] as const) expect(APP_OS_OPERATIONS[name].kind).toBe("subscribe");
    for (const name of PART2) {
      expect(() => shapeOf(name), name).not.toThrow();
      expect(requiredAppOsScope(name, {})).toBe(APP_OS_OPERATIONS[name].scope);
    }
    for (const scope of ["files.read", "memory.read", "blackboard.write"] as const) expect(APP_OS_SCOPES[scope].tier).toBe("ordinary");
  });

  it("accepts exact inputs and refuses unknown keys, paths outside home and unsafe names", () => {
    const inputs: Record<string, object> = {
      "projects.list": {}, "worktrees.list": { projectSlug: "matrix" }, "worktrees.diff": { projectSlug: "matrix", sha: "abc1234" },
      "files.list": { dir: "notes" }, "files.read": { path: "notes/a.md" }, "routines.list": {},
      "integrations.query": { service: "gmail", action: "list_messages" }, "memory.search": { query: "flight" },
      "db.find": { app: "money", table: "expenses", where: { category: "food", amount: { $gt: 3 } }, limit: 50 },
      "db.count": { app: "money", table: "expenses" }, "db.insert": { app: "money", table: "expenses", data: { amount: 4 } },
      "db.update": { app: "money", table: "expenses", id: "e1", data: { amount: 5 } }, "db.delete": { app: "money", table: "expenses", id: "e1" },
      "computers.list": {}, "computers.events": {}, "runs.get": { runId: "run_1" }, "runs.events": { runId: "run_1" },
      "runs.decide": { runId: "run_1", gateId: "g1", decision: "approve" }, "runs.pause": { runId: "run_1" },
      "prs.get": { projectSlug: "matrix", number: 12 }, "store.search": { query: "budget" }, "store.get": { id: "budget" },
      "store.install": { id: "budget" }, "apps.permissions": { slug: "notes" }, "org.apps.list": {},
      "blackboard.views.get": { viewId: "view_01JF9M4T" },
      "blackboard.views.patch": { viewId: "view_01JF9M4T", baseRevision: 1, mutationId: "m1", ops: [], summary: "Rename" },
    };
    for (const name of PART2) {
      const schema = APP_OS_OPERATIONS[name].input;
      expect(schema.safeParse(inputs[name]).success, name).toBe(true);
      expect(schema.safeParse({ ...inputs[name], extra: 1 }).success, name).toBe(false);
    }
    const input = (name: AppOsOperationName, value: unknown) => APP_OS_OPERATIONS[name].input.safeParse(value).success;
    expect(input("files.read", { path: "../etc/passwd" })).toBe(false);
    expect(input("files.read", { path: "/etc/passwd" })).toBe(false);
    expect(input("db.find", { app: "money", table: "expenses; drop table x" })).toBe(false);
    expect(input("db.find", { app: "money", table: "expenses", where: { "a\"b": 1 } })).toBe(false);
    expect(input("db.find", { app: "money", table: "expenses", limit: 10_001 })).toBe(false);
    expect(input("db.insert", { app: "money", table: "expenses", data: { nested: { a: 1 } } })).toBe(false);
  });

  it("marks every operation that changes something as a write, so a source can never run one", () => {
    for (const name of ["db.insert", "db.update", "db.delete", "runs.decide", "runs.pause", "store.install", "blackboard.views.patch",
      "chats.send", "chats.approve", "agents.start", "agents.stop", "apps.open"]) expect(APP_OS_WRITE_OPERATIONS.has(name), name).toBe(true);
    for (const name of ["db.find", "db.count", "files.read", "projects.list", "blackboard.views.get", "store.search"]) {
      expect(APP_OS_WRITE_OPERATIONS.has(name), name).toBe(false);
    }
  });
});

describe("App OS operations, part 2: handlers", () => {
  let h: Harness;
  let home: string;

  beforeEach(async () => {
    h = await harness();
    home = await mkdtemp(join(tmpdir(), "bb-ops2-"));
  });
  afterEach(async () => {
    await h.destroy();
    await rm(home, { recursive: true, force: true });
  });

  const ops = (overrides: Partial<BlackboardOpsDeps> = {}) =>
    createBlackboardOps({ permissions: h.permissions, views: h.repository, log: { warn: vi.fn() }, ...overrides });
  const grant = (view: string, scope: Parameters<Harness["permissions"]["grant"]>[2]) =>
    h.permissions.grant(OWNER, view, scope, h.permissions.installation(OWNER, view));

  it("projects.list lists the folders under projects with relative paths in the declared shape", async () => {
    await mkdir(join(home, "projects", "alpha"), { recursive: true });
    const view = await viewUsing(h.repository, { sources: { projects: { op: "projects.list" } } });
    const rows = result(await ops({ projects: projectsFromHome(home) }).call("projects.list", {}, ctx(view))) as Array<Record<string, unknown>>;
    expect(rows).toEqual([expect.objectContaining({ name: "alpha", path: "projects/alpha", isGit: false, branch: "" })]);
    expect(valueMatchesShape(rows, shapeOf("projects.list"))).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(home);
  });

  it("worktrees.list scopes to the owner and drops the worktree folder", async () => {
    const listWorktrees = vi.fn(async () => ({ ok: true as const, worktrees: [{
      id: "wt_1", projectSlug: "matrix", path: "/home/matrix/home/projects/matrix/worktrees/wt_1", sourceBranch: "main",
      currentBranch: "feat/x", pr: { number: 42 }, dirtyState: "dirty" as const, dirtyCount: 3, createdAt: NOW,
    }] }));
    const view = await viewUsing(h.repository, { sources: { trees: { op: "worktrees.list", input: { projectSlug: "matrix" } } } });
    const rows = result(await ops({ projects: { listWorktrees } as never }).call("worktrees.list", { projectSlug: "matrix" }, ctx(view)));
    expect(rows).toEqual([{ id: "wt_1", project: "matrix", branch: "feat/x", sourceBranch: "main", dirty: "dirty", dirtyCount: 3, prNumber: 42, createdAt: NOW }]);
    expect(valueMatchesShape(rows, shapeOf("worktrees.list"))).toBe(true);
    expect(listWorktrees).toHaveBeenCalledWith("matrix", { type: "user", id: OWNER });
    const missing = await ops({ projects: { listWorktrees: async () => ({ ok: false, status: 404 }) } as never })
      .call("worktrees.list", { projectSlug: "ghost" }, ctx(view));
    expect(code(missing)).toBe("not_found");
  });

  it("worktrees.diff reads a commit only from the owner's own project", async () => {
    const getCommitDiff = vi.fn(async () => ({ ok: true as const, truncated: false, refreshedAt: NOW, files: [
      { path: "src/a.ts", oldPath: null, status: "M", additions: 3, deletions: 1, binary: false, patch: "@@ -1 +1 @@", truncated: false },
      { path: "img.png", oldPath: "old.png", status: "R", additions: null, deletions: null, binary: true, patch: null, truncated: false },
    ] }));
    const getProject = vi.fn(async (slug: string) => (slug === "matrix" ? { ok: true, project: {} } : { ok: false, status: 404 }));
    const view = await viewUsing(h.repository, { sources: { diff: { op: "worktrees.diff", input: { projectSlug: "matrix", sha: "abc1234" } } } });
    const port = { getProject, getCommitDiff } as never;
    const rows = result(await ops({ projects: port }).call("worktrees.diff", { projectSlug: "matrix", sha: "abc1234" }, ctx(view)));
    expect(rows).toEqual([
      { path: "src/a.ts", oldPath: "", status: "M", additions: 3, deletions: 1, binary: false, patch: "@@ -1 +1 @@", truncated: false },
      { path: "img.png", oldPath: "old.png", status: "R", additions: 0, deletions: 0, binary: true, patch: "", truncated: false },
    ]);
    expect(valueMatchesShape(rows, shapeOf("worktrees.diff"))).toBe(true);
    expect(getProject).toHaveBeenCalledWith("matrix", { type: "user", id: OWNER });
    expect(code(await ops({ projects: port }).call("worktrees.diff", { projectSlug: "theirs", sha: "abc1234" }, ctx(view)))).toBe("not_found");
    expect(getCommitDiff).toHaveBeenCalledTimes(1);
  });

  it("prs.get finds one pull request of the owner's project", async () => {
    const listPullRequests = vi.fn(async () => ({ ok: true, refreshedAt: NOW, prs: [
      { number: 12, title: "Add views", author: null, headRef: "feat/views", baseRef: "main", state: "OPEN" },
    ] }));
    const view = await viewUsing(h.repository, { sources: { pr: { op: "prs.get", input: { projectSlug: "matrix", number: 12 } } } });
    const port = { listPullRequests } as never;
    const pr = result(await ops({ projects: port }).call("prs.get", { projectSlug: "matrix", number: 12 }, ctx(view)));
    expect(pr).toEqual({ number: 12, title: "Add views", author: "", headRef: "feat/views", baseRef: "main", state: "OPEN" });
    expect(valueMatchesShape(pr, shapeOf("prs.get"))).toBe(true);
    expect(code(await ops({ projects: port }).call("prs.get", { projectSlug: "matrix", number: 13 }, ctx(view)))).toBe("not_found");
  });

  it("files.list and files.read go through the home path validators", async () => {
    await mkdir(join(home, "notes"), { recursive: true });
    await writeFile(join(home, "notes", "a.md"), "# Plan\nShip views");
    await writeFile(join(home, "notes", "b.bin"), Buffer.from([0, 1, 2, 0]));
    const view = await viewUsing(h.repository, { sources: { notes: { op: "files.list", input: { dir: "notes" } } } });
    const files = ops({ files: filesFromHome(home) });
    const rows = result(await files.call("files.list", { dir: "notes" }, ctx(view))) as Array<{ name: string }>;
    expect(rows.map((row) => row.name)).toEqual(["a.md", "b.bin"]);
    expect(valueMatchesShape(rows, shapeOf("files.list"))).toBe(true);
    const content = result(await files.call("files.read", { path: "notes/a.md" }, ctx(view)));
    expect(content).toEqual({ path: "notes/a.md", text: "# Plan\nShip views", size: 17, mimeType: expect.any(String), truncated: false });
    expect(valueMatchesShape(content, shapeOf("files.read"))).toBe(true);
    expect(code(await files.call("files.read", { path: "notes/b.bin" }, ctx(view)))).toBe("invalid_request");
    expect(code(await files.call("files.read", { path: "notes/missing.md" }, ctx(view)))).toBe("not_found");
    expect(code(await files.call("files.read", { path: "../outside.md" }, ctx(view)))).toBe("invalid_request");
  });

  it("files.read is refused when the view does not declare files", async () => {
    const view = await viewUsing(h.repository, { sources: { projects: { op: "projects.list" } } });
    const reply = await ops({ files: filesFromHome(home) }).call("files.read", { path: "notes/a.md" }, ctx(view));
    expect(reply).toEqual({ ok: false, error: { code: "undeclared", message: expect.any(String), scope: "files.read" } });
  });

  it("routines.list lists cron jobs without their prompts or targets", async () => {
    const listJobs = vi.fn(() => [
      { id: "job_1", name: "Morning brief", message: "read my secret inbox", schedule: { type: "cron", cron: "0 8 * * *" }, target: { channel: "telegram", chatId: "42" }, createdAt: NOW, lastRunAt: NOW },
      { id: "job_2", name: "Stretch", message: "stand up", schedule: { type: "interval", intervalMs: 3_600_000 }, createdAt: NOW },
    ]);
    const view = await viewUsing(h.repository, { sources: { routines: { op: "routines.list" } } });
    const rows = result(await ops({ routines: { listJobs } as never }).call("routines.list", {}, ctx(view)));
    expect(rows).toEqual([
      { id: "job_1", name: "Morning brief", schedule: "cron 0 8 * * *", lastRunAt: NOW, createdAt: NOW },
      { id: "job_2", name: "Stretch", schedule: "every 60 min", lastRunAt: "", createdAt: NOW },
    ]);
    expect(valueMatchesShape(rows, shapeOf("routines.list"))).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/secret|telegram/);
  });

  it("memory.search recalls memories in the declared shape", async () => {
    const recall = vi.fn(() => [{ id: "m1", content: "Prefers aisle seats", source: "chat", category: "travel", createdAt: NOW, updatedAt: null }]);
    const view = await viewUsing(h.repository, { sources: { memory: { op: "memory.search", input: { query: "seat" } } } });
    const rows = result(await ops({ memory: { recall } }).call("memory.search", { query: "seat", limit: 5 }, ctx(view)));
    expect(rows).toEqual([{ id: "m1", content: "Prefers aisle seats", category: "travel", source: "chat", at: NOW }]);
    expect(valueMatchesShape(rows, shapeOf("memory.search"))).toBe(true);
    expect(recall).toHaveBeenCalledWith("seat", { limit: 5 });
  });

  describe("db.*", () => {
    let appDb: AppDb;
    beforeEach(async () => {
      const pglite = await KyselyPGlite.create();
      appDb = createAppDb({ dialect: pglite.dialect }).db;
      await appDb.bootstrap();
      await appDb.createAppSchema("money");
      await appDb.createTable("money", "expenses", { amount: "number", category: "text" });
      await appDb.createAppSchema("diary");
      await appDb.createTable("diary", "entries", { body: "text" });
    });
    afterEach(async () => {
      await appDb.destroy();
    });

    async function moneyView() {
      const { id } = await h.repository.createView(OWNER, { kind: "app", name: "Money", createdBy: "owner", spec: {
        apps: ["money"],
        sources: { spend: { op: "db.find", input: { app: "money", table: "expenses" } } },
        root: { id: "n_root", type: "layout.stack", props: { gap: "md" }, children: [], actions: {
          add: { op: "db.insert", input: { app: "money", table: "expenses" } },
          edit: { op: "db.update", input: { app: "money", table: "expenses" } },
          remove: { op: "db.delete", input: { app: "money", table: "expenses" } },
        } },
      } });
      return id;
    }

    it("reads, counts and writes the tables of the apps the view lists", async () => {
      const view = await moneyView();
      const db = ops({ db: createQueryEngine(appDb) });
      const inserted = result(await db.call("db.insert", { app: "money", table: "expenses", data: { amount: 12, category: "food" } }, ctx(view))) as { id: string };
      expect(valueMatchesShape(inserted, shapeOf("db.insert"))).toBe(true);
      await db.call("db.insert", { app: "money", table: "expenses", data: { amount: 30, category: "rent" } }, ctx(view));
      const rows = result(await db.call("db.find", { app: "money", table: "expenses", where: { amount: { $gt: 20 } } }, ctx(view))) as Array<Record<string, unknown>>;
      expect(rows).toEqual([expect.objectContaining({ amount: 30, category: "rent" })]);
      expect(valueMatchesShape(rows, shapeOf("db.find"))).toBe(true);
      expect(typeof rows[0]!.created_at).toBe("string");
      expect(result(await db.call("db.count", { app: "money", table: "expenses" }, ctx(view)))).toBe(2);
      expect(result(await db.call("db.update", { app: "money", table: "expenses", id: inserted.id, data: { amount: 13 } }, ctx(view)))).toEqual({ ok: true });
      expect(result(await db.call("db.delete", { app: "money", table: "expenses", id: inserted.id }, ctx(view)))).toEqual({ ok: true });
      expect(result(await db.call("db.count", { app: "money", table: "expenses" }, ctx(view)))).toBe(1);
    });

    it("refuses the tables of an app the view does not list", async () => {
      const view = await moneyView();
      const db = ops({ db: createQueryEngine(appDb) });
      expect(code(await db.call("db.find", { app: "diary", table: "entries" }, ctx(view)))).toBe("denied");
      expect(code(await db.call("db.insert", { app: "diary", table: "entries", data: { body: "x" } }, ctx(view)))).toBe("denied");
      expect(code(await db.call("db.find", { app: "money", table: "expenses" }, ctx(view, OTHER)))).toBe("not_found");
    });

    it("never sends a database error to the client", async () => {
      const view = await moneyView();
      const warn = vi.fn();
      const reply = await createBlackboardOps({ permissions: h.permissions, views: h.repository, db: createQueryEngine(appDb), log: { warn } })
        .call("db.find", { app: "money", table: "missing_table" }, ctx(view));
      expect(reply).toEqual({ ok: false, error: { code: "unavailable", message: "This is unavailable right now" } });
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/relation|missing_table/);
    });
  });

  it("store.search and store.get list gallery apps; store.install needs the owner's approval", async () => {
    const listing = { id: "budget", name: "Budget", collection: "personal", category: "Money", description: "Track spend", tagline: "Know where it goes",
      icon: "budget", accent: "forest", view: "finance", entity: "Expense", fields: [], services: [], importGoal: "x", highlights: ["a"], installed: false };
    const gallery = {
      list: vi.fn(async () => [listing, { ...listing, id: "trips", name: "Trips", collection: "business", installed: true }]),
      install: vi.fn(async () => ({ status: "installed", slug: "budget", name: "Budget", path: "apps/budget" })),
    };
    const view = await viewUsing(h.repository, { sources: { apps: { op: "store.search" } }, actions: { install: { op: "store.install" } } });
    const store = ops({ store: gallery as never });
    const rows = result(await store.call("store.search", { query: "budg" }, ctx(view)));
    expect(rows).toEqual([{ id: "budget", name: "Budget", collection: "personal", category: "Money", description: "Track spend", tagline: "Know where it goes", installed: false }]);
    expect(valueMatchesShape(rows, shapeOf("store.search"))).toBe(true);
    expect(valueMatchesShape(result(await store.call("store.get", { id: "trips" }, ctx(view))), shapeOf("store.get"))).toBe(true);
    expect(code(await store.call("store.get", { id: "ghost" }, ctx(view)))).toBe("not_found");
    expect(code(await store.call("store.install", { id: "budget" }, ctx(view)))).toBe("approval_required");
    expect(gallery.install).not.toHaveBeenCalled();
    await grant(view, "apps.write");
    expect(result(await store.call("store.install", { id: "budget" }, ctx(view)))).toEqual({ installId: "budget", status: "installed" });
  });

  it("apps.permissions reads the app manifest and the owner's capability policy", async () => {
    await mkdir(join(home, "apps", "notes"), { recursive: true });
    await writeFile(join(home, "apps", "notes", "matrix.json"), JSON.stringify({
      name: "Notes", slug: "notes", version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0",
      permissions: ["chats.read", "launch.missiles"], storage: { tables: { notes: { columns: { body: "text" } } } },
    }));
    await mkdir(join(home, "system"), { recursive: true });
    await writeFile(join(home, "system", "app-capabilities.json"), JSON.stringify({ apps: { notes: { services: { gmail: ["list_messages"] } } } }));
    const view = await viewUsing(h.repository, { sources: { perms: { op: "apps.permissions", input: { slug: "notes" } } } });
    const reply = result(await ops({ appPermissions: appPermissionsFromHome(home) }).call("apps.permissions", { slug: "notes" }, ctx(view)));
    expect(reply).toEqual({ runsOn: "static", scopes: ["chats.read"], data: ["notes"], integrations: ["gmail"] });
    expect(valueMatchesShape(reply, shapeOf("apps.permissions"))).toBe(true);
    const missing = await ops({ appPermissions: appPermissionsFromHome(home) }).call("apps.permissions", { slug: "ghost" }, ctx(view));
    expect(code(missing)).toBe("not_found");
  });

  it("blackboard.views.get and .patch read and change the owner's own views", async () => {
    const target = await viewUsing(h.repository, { sources: {} });
    const view = await viewUsing(h.repository, { sources: { other: { op: "blackboard.views.get", input: { viewId: target } } },
      actions: { rename: { op: "blackboard.views.patch" } } });
    const views = ops();
    const got = result(await views.call("blackboard.views.get", { viewId: target }, ctx(view))) as { view: { name: string }; revision: number };
    expect(got).toEqual({ view: expect.objectContaining({ name: "Ops" }), revision: 1 });
    expect(valueMatchesShape(got, shapeOf("blackboard.views.get"))).toBe(true);
    const patched = await views.call("blackboard.views.patch", {
      viewId: target, baseRevision: 1, mutationId: "m1", ops: [{ op: "replace", path: "/name", value: "Renamed" }], summary: "Rename",
    }, ctx(view));
    expect(patched).toEqual({ ok: true, result: { revision: 2 } });
    expect((await h.repository.getView(OWNER, target)).view.name).toBe("Renamed");
    const stale = await views.call("blackboard.views.patch", {
      viewId: target, baseRevision: 1, mutationId: "m2", ops: [{ op: "replace", path: "/name", value: "Again" }], summary: "Rename",
    }, ctx(view));
    expect(code(stale)).toBe("conflict");
    const theirs = await viewUsing(h.repository, { sources: {} }, OTHER);
    expect(code(await views.call("blackboard.views.get", { viewId: theirs }, ctx(view)))).toBe("not_found");
  });

  it("answers unavailable for operations whose backing module does not exist yet", async () => {
    const view = await viewUsing(h.repository, { sources: {
      q: { op: "integrations.query", input: { service: "gmail", action: "list" } }, computers: { op: "computers.list" },
      run: { op: "runs.get", input: { runId: "run_1" } }, org: { op: "org.apps.list" },
    } });
    const all = ops();
    for (const [name, input] of [["integrations.query", { service: "gmail", action: "list" }], ["computers.list", {}], ["runs.get", { runId: "run_1" }], ["org.apps.list", {}]] as const) {
      expect(code(await all.call(name, input, ctx(view))), name).toBe("unavailable");
    }
    const sink = { event: vi.fn(), close: vi.fn() };
    expect(code(await all.open("computers.events", {}, ctx(view), sink))).toBe("unavailable");
  });
});

describe("live streams", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
    vi.useFakeTimers();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await h.destroy();
  });

  it("forwards new messages of the Chat from the outbox, and nothing of other owners", async () => {
    const message = (id: string, text: string) => ({ id, chatId: "chat_one", seq: 1, role: "assistant", state: "committed", parts: [{ type: "text", text }], createdAt: NOW });
    let messages = [message("msg_1", "Hello")];
    let sink: ((input: { owner: { type: string; ownerId: string }; event: { chatId: string; eventType: string } }) => void) | null = null;
    const dispose = vi.fn();
    const chats = {
      getDetail: vi.fn(async () => ({ record: {}, messages, turns: [], runs: [], activities: [] })),
      registerOutboxSink: vi.fn((next: typeof sink) => { sink = next; return { dispose }; }),
    };
    const view = await viewUsing(h.repository, { sources: { thread: { op: "chats.stream", input: { chatId: "chat_one" }, live: true } } as never });
    const events: unknown[] = [];
    const opened = await createBlackboardOps({ permissions: h.permissions, chats: chats as never, log: { warn: vi.fn() } })
      .open("chats.stream", { chatId: "chat_one" }, ctx(view), { event: (event) => events.push(event), close: vi.fn() });
    expect(opened.ok).toBe(true);
    expect(events).toHaveLength(1);
    messages = [...messages, message("msg_2", "Booked")];
    sink!({ owner: { type: "personal", ownerId: OTHER }, event: { chatId: "chat_one", eventType: "run.message" } });
    sink!({ owner: { type: "personal", ownerId: OWNER }, event: { chatId: "chat_two", eventType: "run.message" } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(chats.getDetail).toHaveBeenCalledTimes(1);
    sink!({ owner: { type: "personal", ownerId: OWNER }, event: { chatId: "chat_one", eventType: "run.message" } });
    sink!({ owner: { type: "personal", ownerId: OWNER }, event: { chatId: "chat_one", eventType: "run.completed" } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(chats.getDetail).toHaveBeenCalledTimes(2);
    expect(events.at(-1)).toEqual({ type: "message", message: { id: "msg_2", chatId: "chat_one", role: "assistant", text: "Booked", at: NOW } });
    expect(events).toHaveLength(2);
    if (opened.ok) opened.close();
    expect(dispose).toHaveBeenCalled();
  });

  it("notifications.events re-reads open notices every 15 s and sends only a changed snapshot", async () => {
    let open = [{ id: "00000000-0000-4000-8000-000000000001", kind: "approval", source: "canonical_chat", title: "Approve", preview: "", urgency: "high", chatId: "chat_one", at: NOW }];
    const listOpen = vi.fn(async () => open);
    const view = await viewUsing(h.repository, { sources: { notices: { op: "notifications.events" } } });
    const events: unknown[] = [];
    const opened = await createBlackboardOps({ permissions: h.permissions, notifications: { listOpen }, log: { warn: vi.fn() } })
      .open("notifications.events", {}, ctx(view), { event: (event) => events.push(event), close: vi.fn() });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(events).toHaveLength(1);
    open = [];
    await vi.advanceTimersByTimeAsync(15_000);
    expect(events).toEqual([expect.objectContaining({ type: "snapshot" }), { type: "snapshot", notices: [] }]);
    if (opened.ok) opened.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(listOpen).toHaveBeenCalledTimes(3);
  });
});
