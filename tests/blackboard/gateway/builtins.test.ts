// Spec 2797 → Today's Matrix, rebuilt with views (D2): Chats is a `kind:
// chat` view, one per owner, made from the OS template on first use. Faults
// caught: two shells opening Chats at once making two views; opening Chats
// moving the owner's home; a deleted copy coming back instead of a fresh
// one; another owner's copy being returned; the route answering without an
// owner, with the flag off, past its body limit, or with server details.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BlackboardRepository } from "../../../packages/gateway/src/blackboard/repository.js";
import { BlackboardService } from "../../../packages/gateway/src/blackboard/service.js";
import { BlackboardSubscriptionHub } from "../../../packages/gateway/src/blackboard/subscriptions.js";
import { createBlockCatalog, viewValidator } from "../../../packages/gateway/src/blackboard/validate.js";
import { BuiltinViewLibrary, ensureBuiltinView } from "../../../packages/gateway/src/blackboard/builtins.js";
import { createStarterRoutes } from "../../../packages/gateway/src/blackboard/starter-routes.js";
import { StarterLibrary } from "../../../packages/gateway/src/blackboard/starters.js";

const HOME = resolve(__dirname, "../../../home");
const OWNER = "user_a";
const OTHER = "user_b";
const catalog = createBlockCatalog();

describe("built-in views", () => {
  let pglite: InstanceType<typeof KyselyPGlite>;
  let repository: BlackboardRepository;
  let hub: BlackboardSubscriptionHub;
  let enabled: boolean;
  let user: string | null;
  let builtins: BuiltinViewLibrary;
  let app: ReturnType<typeof createStarterRoutes>;

  beforeEach(async () => {
    pglite = await KyselyPGlite.create();
    repository = new BlackboardRepository(pglite.dialect, { validate: viewValidator(catalog) });
    await repository.bootstrap();
    hub = new BlackboardSubscriptionHub();
    enabled = true;
    user = OWNER;
    builtins = new BuiltinViewLibrary({ homePath: HOME });
    app = createStarterRoutes({
      service: new BlackboardService({ repository, catalog, hub, log: { warn: vi.fn() } }),
      starters: new StarterLibrary({ homePath: HOME }),
      builtins: { load: (id) => builtins.load(id) },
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

  const post = (id: string, body: unknown = {}) => app.request(`/builtins/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("makes the owner's Chats view once, from the template, without moving home", async () => {
    const first = await post("chats");
    expect(first.status).toBe(201);
    const { viewId } = (await first.json()) as { viewId: string };
    const again = await post("chats");
    expect(again.status).toBe(200);
    expect(((await again.json()) as { viewId: string }).viewId).toBe(viewId);
    const { view } = await repository.getView(OWNER, viewId);
    expect(view.kind).toBe("chat");
    expect(view.name).toBe("Chats");
    const space = await repository.getOrCreateSpace(OWNER);
    expect(space.space.views).toEqual([viewId]);
    expect(space.space.home).toBeNull();
  });

  it("never holds two live copies: the database refuses a second one and opening still finds the first", async () => {
    // PGlite runs one connection, so two racing transactions cannot be shown here;
    // the space-row lock serialises them on Postgres and this index backs it up.
    const template = await builtins.load("chats");
    const first = await ensureBuiltinView(repository, OWNER, "chats", template);
    const { kind, name, ...spec } = template;
    await expect(repository.createView(OWNER, { kind, name, spec, createdBy: "owner", forkedFrom: "builtin:chats" })).rejects.toMatchObject({ code: "23505" });
    expect(await ensureBuiltinView(repository, OWNER, "chats", template)).toEqual({ viewId: first.viewId, created: false });
    expect((await repository.listViews(OWNER, {})).length).toBe(1);
  });

  it("makes Settings a kind: os view the same way", async () => {
    const response = await post("settings");
    expect(response.status).toBe(201);
    const { viewId } = (await response.json()) as { viewId: string };
    expect((await repository.getView(OWNER, viewId)).view).toMatchObject({ kind: "os", name: "Settings" });
    expect(((await (await post("settings")).json()) as { viewId: string }).viewId).toBe(viewId);
  });

  it("keeps each owner's copy to that owner, and makes a fresh one after a delete", async () => {
    const template = await builtins.load("chats");
    const mine = await ensureBuiltinView(repository, OWNER, "chats", template);
    const theirs = await ensureBuiltinView(repository, OTHER, "chats", template);
    expect(theirs.viewId).not.toBe(mine.viewId);
    await repository.deleteView(OWNER, mine.viewId, { baseRevision: 1 });
    const fresh = await ensureBuiltinView(repository, OWNER, "chats", template);
    expect(fresh.created).toBe(true);
    expect(fresh.viewId).not.toBe(mine.viewId);
  });

  it("guards the route: owner, gate, known ids, body limit, generic errors", async () => {
    user = null;
    expect((await post("chats")).status).toBe(401);
    user = OWNER;
    enabled = false;
    expect((await post("chats")).status).toBe(404);
    enabled = true;
    expect((await post("settingz")).status).toBe(400);
    expect((await post("chats", { extra: true })).status).toBe(400);
    expect((await post("chats", { padding: "x".repeat(4096) })).status).toBe(413);
    builtins = new BuiltinViewLibrary({ homePath: join(tmpdir(), "bb-no-home") });
    const missing = await post("chats");
    expect(missing.status).toBe(503);
    expect(JSON.stringify(await missing.json())).not.toMatch(/shell-templates|bb-no-home|ENOENT/);
  });
});
