// Spec 2797 → Apps worth suggesting first (D6, T100): Notes, Tasks, Inbox,
// Agent board and Money ship as gallery specs. Faults caught: a suggested app
// the validator would refuse (so adding it fails for every owner), or one
// that shows a figure not taken from a binding; a spec naming an operation
// the App OS does not have, running a write as a source, filling an input the
// operation's contract refuses, or reading an app table it does not list;
// Money drifting from the spec's Money shape; a block that does not draw;
// adding an app twice, for another owner, without a home on an empty space,
// or moving an existing home; the route answering without an owner, with the
// flag off, or with server details.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { APP_OS_OPERATIONS, APP_OS_WRITE_OPERATIONS } from "@matrix-os/contracts/app-os";
import { HOST_ACTION_OPS, type BlackboardView, type ViewNode } from "@matrix-os/contracts/blackboard";
import { BlockThemeProvider } from "../../packages/blocks/src/index";
import { BlackboardRepository } from "../../packages/gateway/src/blackboard/repository.js";
import { BlackboardService } from "../../packages/gateway/src/blackboard/service.js";
import { BlackboardSubscriptionHub } from "../../packages/gateway/src/blackboard/subscriptions.js";
import { fillTemplates } from "../../packages/gateway/src/blackboard/sources.js";
import { createBlockCatalog, validateView, viewValidator } from "../../packages/gateway/src/blackboard/validate.js";
import { createStarterRoutes } from "../../packages/gateway/src/blackboard/starter-routes.js";
import { StarterLibrary } from "../../packages/gateway/src/blackboard/starters.js";
import { addSuggestedApp, SUGGESTED_APP_IDS, SuggestedAppLibrary, type SuggestedAppId } from "../../packages/gateway/src/blackboard/suggested.js";
import { hostOpFor } from "../../shell/src/blackboard/host/host-ops";
import { Renderer, type SourceResults } from "../../shell/src/blackboard/host/Renderer";
import { SUGGESTED_APPS } from "../../shell/src/blackboard/host/types";
import { moneyView } from "./fixtures/money-view";

const HOME = resolve(__dirname, "../../home");
const OWNER = "user_a";
const OTHER = "user_b";
const VIEW_ID = "view_01JF9M4TAAAAAAAAAAAAAAAAAA";
const ROW_ID = "row_1";
const catalog = createBlockCatalog();
const library = new SuggestedAppLibrary({ homePath: HOME });

type Source = { op: string; input?: Record<string, unknown>; live?: boolean } | { from: string; transform: unknown[] };

/** The fields each app's rows have: a real app's declared columns, or the spec's Money shape. */
function tableFields(app: string, table: string): string[] {
  if (app === "money") return Object.keys(moneyRows()[0]!);
  const manifest = JSON.parse(readFileSync(join(HOME, "apps", app, "matrix.json"), "utf8")) as { storage: { tables: Record<string, { columns: Record<string, string> }> } };
  const columns = manifest.storage.tables[table]?.columns;
  if (!columns) throw new Error(`${app} has no table ${table}`);
  return ["id", "created_at", "updated_at", ...Object.keys(columns)];
}

function moneyRows() {
  return [
    { id: "e1", date: "2026-12-03", merchant: "Market", category: "Food", amount: 42.5, month: "2026-12" },
    { id: "e2", date: "2026-12-09", merchant: "Rail", category: "Travel", amount: 18, month: "2026-12" },
  ];
}

/** Rows shaped like each operation's contract, so bindings meet real shapes. */
function sample(op: string, input: Record<string, unknown> = {}): unknown {
  if (op === "db.count") return 3;
  if (op === "db.find") {
    if (input.app === "money") return moneyRows();
    if (input.app === "notes") return [{ id: ROW_ID, title: "Groceries", content: "Milk and eggs", pinned: false, tags: "", updated_at: "2026-12-15T09:00:00.000Z" }];
    return [{ id: ROW_ID, title: "Book the venue", project: "Party", due: "2026-12-20T00:00:00.000Z", priority: "high", status: "open", done: false }];
  }
  if (op === "chats.list") return [{ id: "chat_1", title: "Import recipes", preview: "Merge?", lifecycle: "active", attention: "approval_required", status: "waiting_for_approval", messageCount: 3, updatedAt: "2026-12-15T09:00:00.000Z" }];
  if (op === "notifications.list") return [{ id: "8a6e0804-2bd0-4672-b79e-d00bb8b1e3e4", kind: "approval", source: "canonical_chat", title: "Builder needs you", preview: "Merge?", urgency: "high", chatId: "chat_1", at: "2026-12-15T09:00:00.000Z" }];
  if (op === "agents.list") return [{ id: "sess_1", agent: "claude", status: "running", project: "recipes", startedAt: "2026-12-15T08:00:00.000Z", lastActivityAt: "2026-12-15T09:00:00.000Z" }];
  throw new Error(`No sample for ${op}`);
}

function results(view: BlackboardView): SourceResults {
  return Object.fromEntries(Object.entries(view.sources as Record<string, Source>).map(([name, source]) => {
    if ("op" in source) return [name, { ok: true as const, data: sample(source.op, source.input) }];
    return [name, { ok: true as const, data: [{ category: "Food", amount: 42.5 }, { category: "Travel", amount: 18 }] }];
  }));
}

function allNodes(node: ViewNode): ViewNode[] {
  return [node, ...(node.children ?? []).flatMap(allNodes)];
}

/** The state a view acts on once the owner has picked something: nothing left unset. */
function pickedState(view: BlackboardView): Record<string, unknown> {
  return Object.fromEntries(Object.entries(view.state ?? {}).map(([key, value]) => [key, value ?? ROW_ID]));
}

/** What a block's event carries, as the block emits it. */
function eventPayload(node: ViewNode, event: string): Record<string, unknown> {
  if (node.type === "form") {
    const fields = (node.props?.fields ?? []) as Array<{ name: string; kind?: string }>;
    return { values: Object.fromEntries(fields.map((field) => [field.name, field.kind === "number" ? 12 : field.kind === "date" ? "2026-12-15" : "Lunch"])) };
  }
  if (event === "rowSelect") return { row: { id: ROW_ID } };
  if (event === "change" || event === "submit") return { value: node.type === "select" ? "codex" : "2026-11" };
  return {};
}

async function load(id: SuggestedAppId): Promise<BlackboardView> {
  return { ...(await library.load(id)), id: VIEW_ID } as BlackboardView;
}

describe("suggested apps in home/shell-templates/suggested", () => {
  it("are the five apps the empty board offers, named as it names them", async () => {
    expect([...SUGGESTED_APP_IDS]).toEqual(SUGGESTED_APPS.map((app) => app.id));
    for (const app of SUGGESTED_APPS) expect((await library.load(app.id)).name).toBe(app.label);
  });

  it.each(SUGGESTED_APP_IDS)("%s validates as the owner's own view, with no rule set aside", async (id) => {
    const view = await load(id);
    expect(view.kind).toBe("app");
    expect(validateView(view, { catalog, author: "owner" })).toEqual([]);
    expect(JSON.stringify(view)).not.toContain("override");
  });

  it.each(SUGGESTED_APP_IDS)("%s shows no figure that is not bound to data", async (id) => {
    // The kernel's check: any figure in a prop the owner did not type is refused.
    const issues = validateView(await load(id), { catalog, author: "kernel", ownerText: "" });
    expect(issues.filter((issue) => issue.rule === "numbers-from-data")).toEqual([]);
  });

  it.each(SUGGESTED_APP_IDS)("%s reads only App OS operations, with inputs their contracts accept", async (id) => {
    const view = await load(id);
    const state = pickedState(view);
    for (const [name, source] of Object.entries(view.sources as Record<string, Source>)) {
      if (!("op" in source)) {
        expect(Object.hasOwn(view.sources, source.from), name).toBe(true);
        continue;
      }
      const operation = APP_OS_OPERATIONS[source.op as keyof typeof APP_OS_OPERATIONS];
      expect(operation, source.op).toBeDefined();
      expect(APP_OS_WRITE_OPERATIONS.has(source.op), `${source.op} is a write`).toBe(false);
      const input = fillTemplates(source.input ?? {}, { state, params: {} }) as Record<string, unknown>;
      expect(operation.input.safeParse(input).success, `${name}: ${JSON.stringify(input)}`).toBe(true);
      if (source.op.startsWith("db.")) expect(view.apps ?? [], name).toContain(input.app);
    }
  });

  it.each(SUGGESTED_APP_IDS)("%s runs only host ops and App OS actions whose filled inputs pass", async (id) => {
    const view = await load(id);
    const state = pickedState(view);
    const picked = { ...view, state } as BlackboardView;
    for (const node of allNodes(view.root)) {
      for (const [event, action] of Object.entries(node.actions ?? {})) {
        const payload = eventPayload(node, event);
        if ((HOST_ACTION_OPS as readonly string[]).includes(action.op)) {
          expect(hostOpFor(picked, node.id, event, payload), `${node.id}.${event}`).toBeTruthy();
          continue;
        }
        const operation = APP_OS_OPERATIONS[action.op as keyof typeof APP_OS_OPERATIONS];
        expect(operation, action.op).toBeDefined();
        const { row, ...params } = payload;
        const input = fillTemplates(action.input ?? {}, { state, params, row: row ?? {} }) as Record<string, unknown>;
        expect(operation.input.safeParse(input).success, `${node.id}.${event}: ${JSON.stringify(input)}`).toBe(true);
        if (action.op.startsWith("db.")) {
          expect(view.apps ?? []).toContain(input.app);
          const written = Object.keys((input.data ?? {}) as Record<string, unknown>);
          expect(tableFields(String(input.app), String(input.table))).toEqual(expect.arrayContaining(written));
        }
      }
    }
  });

  it("keeps Money on the spec's Money shape: the expenses table of the month in its state", async () => {
    const view = await load("money");
    const fixture = moneyView();
    expect(view.apps).toEqual(fixture.apps);
    const spend = view.sources.spend as { op: string; input: Record<string, unknown> };
    const expected = fixture.sources.spend as { op: string; input: Record<string, unknown> };
    expect(spend.op).toBe(expected.op);
    expect({ ...spend.input, where: Object.keys(spend.input.where as object) }).toEqual({ ...expected.input, where: Object.keys(expected.input.where as object) });
    expect(view.sources.byCategory).toEqual(fixture.sources.byCategory);
    const fields = new Set(tableFields("money", "expenses"));
    const named = allNodes(view.root).filter((node) => node.type === "table").flatMap((node) => (node.props!.columns as Array<{ field: string }>).map((column) => column.field));
    expect(named.length).toBeGreaterThan(0);
    for (const field of named) expect(fields.has(field), field).toBe(true);
  });

  it.each(SUGGESTED_APP_IDS)("%s draws every block from data shaped like its operations", async (id) => {
    const view = await load(id);
    const markup = renderToStaticMarkup(createElement(BlockThemeProvider, { theme: { preset: "night" } }, createElement(Renderer, { view, results: results(view), width: 1240 })));
    for (const node of allNodes(view.root)) expect(markup, node.id).toContain(`data-node-id="${node.id}"`);
    expect(markup).not.toContain("This could not load");
  });

  it("refuses an id that is not a suggested app", async () => {
    await expect(library.load("../starters" as SuggestedAppId)).rejects.toThrow();
  });
});

describe("adding a suggested app", () => {
  let pglite: InstanceType<typeof KyselyPGlite>;
  let repository: BlackboardRepository;

  beforeEach(async () => {
    pglite = await KyselyPGlite.create();
    repository = new BlackboardRepository(pglite.dialect, { validate: viewValidator(catalog) });
    await repository.bootstrap();
  });

  afterEach(async () => {
    await repository.destroy();
  });

  it("copies the app as the owner's view, makes it home on an empty space, and adds it once", async () => {
    const template = await library.load("notes");
    const first = await addSuggestedApp(repository, OWNER, "notes", template, { mutationId: "app_1" });
    expect(first).toMatchObject({ created: true, home: true });
    const space = await repository.getOrCreateSpace(OWNER);
    expect(space.space.home).toBe(first.viewId);
    expect(first.spaceRevision).toBe(space.revision);
    const { view, revision } = await repository.getView(OWNER, first.viewId);
    expect(revision).toBe(1);
    expect(view.root).toEqual(template.root);
    expect((await repository.listVersions(OWNER, first.viewId, { limit: 5 })).map((version) => version.author)).toEqual(["owner"]);

    const again = await addSuggestedApp(repository, OWNER, "notes", template, { mutationId: "app_2" });
    expect(again).toEqual({ viewId: first.viewId, created: false, home: true, spaceRevision: null });
    expect(await repository.listViews(OWNER, {})).toHaveLength(1);
    expect((await repository.getOrCreateSpace(OTHER)).space.views).toEqual([]);
  });

  it("adds a second app beside the home without moving it", async () => {
    const notes = await addSuggestedApp(repository, OWNER, "notes", await library.load("notes"), { mutationId: "app_a" });
    const money = await addSuggestedApp(repository, OWNER, "money", await library.load("money"), { mutationId: "app_b" });
    expect(money).toMatchObject({ created: true, home: false, spaceRevision: null });
    const space = await repository.getOrCreateSpace(OWNER);
    expect(space.space.home).toBe(notes.viewId);
    expect(space.space.views).toEqual([notes.viewId, money.viewId]);
  });
});

describe("POST /api/blackboard/suggested/:id", () => {
  let pglite: InstanceType<typeof KyselyPGlite>;
  let repository: BlackboardRepository;
  let service: BlackboardService;
  let hub: BlackboardSubscriptionHub;
  let enabled: boolean;
  let user: string | null;
  let suggested: Pick<SuggestedAppLibrary, "load">;
  let app: ReturnType<typeof createStarterRoutes>;

  beforeEach(async () => {
    pglite = await KyselyPGlite.create();
    repository = new BlackboardRepository(pglite.dialect, { validate: viewValidator(catalog) });
    await repository.bootstrap();
    hub = new BlackboardSubscriptionHub();
    service = new BlackboardService({ repository, catalog, hub, log: { warn: vi.fn() } });
    enabled = true;
    user = OWNER;
    suggested = library;
    app = createStarterRoutes({
      service,
      starters: new StarterLibrary({ homePath: HOME }),
      suggested: { load: (id: SuggestedAppId) => suggested.load(id) },
      gate: { isEnabled: async () => enabled },
      getUserId: () => {
        if (!user) throw new Error("missing user");
        return user;
      },
      log: { warn: vi.fn() },
    });
  });

  afterEach(async () => {
    hub.close();
    await repository.destroy();
  });

  const post = (id: string, body: unknown) => app.request(`/suggested/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("adds the app once and tells the owner's shells", async () => {
    const frames: string[] = [];
    hub.connect({ connectionId: "c1", ownerId: OWNER, send: (message) => frames.push(message) });
    const response = await post("agent-board", { mutationId: "app_route" });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { viewId: string; created: boolean; home: boolean };
    expect(body).toEqual({ viewId: expect.stringMatching(/^view_/), created: true, home: true });
    await vi.waitFor(() => {
      expect(frames.some((frame) => frame.includes("\"view.created\""))).toBe(true);
      expect(frames.some((frame) => frame.includes("\"space.patched\""))).toBe(true);
    });
    const again = await post("agent-board", { mutationId: "app_route_2" });
    expect(again.status).toBe(200);
    expect(((await again.json()) as { viewId: string }).viewId).toBe(body.viewId);
  });

  it("answers 401 without an owner, 404 with the flag off, 400 for an unknown app and 413 for a large body", async () => {
    user = null;
    expect((await post("notes", { mutationId: "m1" })).status).toBe(401);
    user = OWNER;
    enabled = false;
    expect((await post("notes", { mutationId: "m1" })).status).toBe(404);
    enabled = true;
    expect((await post("..%2Fchats", { mutationId: "m1" })).status).toBe(400);
    expect((await post("calendar", { mutationId: "m1" })).status).toBe(400);
    expect((await post("notes", { mutationId: "not ok!" })).status).toBe(400);
    expect((await post("notes", { mutationId: "m1", padding: "x".repeat(4096) })).status).toBe(413);
  });

  it("answers a missing template with a generic 503, never a path", async () => {
    suggested = new SuggestedAppLibrary({ homePath: join(tmpdir(), "bb-no-home") });
    const response = await post("money", { mutationId: "m1" });
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toMatch(/shell-templates|bb-no-home|ENOENT/);
  });
});
