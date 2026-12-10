import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { sql } from "kysely";
import { CHAT_DEFAULTS_MAX_PROJECTS, ChatDefaultsSchema } from "@matrix-os/contracts";
import { CanonicalChatOrchestrator } from "../../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry } from "../../../packages/gateway/src/chat/provider-adapter.js";
import { ChatDefaultsRepository } from "../../../packages/gateway/src/chat/chat-defaults-repository.js";
import { createChatDefaultsRoutes } from "../../../packages/gateway/src/chat/chat-defaults-routes.js";
import { adapter, catalog } from "../chat-orchestrator-test-support.js";
import { createWs5TestApp, WS5_TEST_ENV } from "./ws5-test-app.js";
import { chatDefaultsCatalog } from "../../ui/chat/chat-defaults-fixtures.js";

const ownerId = "user_ws5_owner";
const principal = { userId: ownerId, source: "jwt" as const };
const sol = { instanceId: "codex_default", model: "gpt-5.6-sol" };
const opus = { instanceId: "claude_default", model: "claude-opus-5", options: [{ id: "effort", value: "high" }],
  interactionMode: "plan", permissionMode: "supervised" };
let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let orchestrator: CanonicalChatOrchestrator;

beforeEach(async () => {
  // Turn admission reads the shared Studio flag from the host environment, as on a dev build with every flag on.
  vi.stubEnv("MATRIX_FLAGS", "all");
  h = await createWs5TestApp(ownerId);
  orchestrator = new CanonicalChatOrchestrator({ repository: h.chats, catalog: { getCatalog: async () => catalog() },
    adapters: new CanonicalChatProviderRegistry([adapter(async function* () { yield { type: "run.completed", outcome: "completed" }; })]),
    executionRoots: {
      resolve: async (_owner, ref) => ({ ref, fingerprint: "a".repeat(64), primaryWorkspaceRoot: "/workspace/project", projectSlug: "project" }),
      revalidate: async (_owner, provenance) => ({ ...provenance, primaryWorkspaceRoot: "/workspace/project" }),
    } });
});
afterEach(async () => {
  await orchestrator?.close();
  await h?.destroy();
  vi.unstubAllEnvs();
});

const send = (method: "GET" | "PUT", path: string, body?: unknown) => h.app.request(path, {
  method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }),
});
async function defaults() {
  const response = await send("GET", "/api/chat/defaults");
  expect(response.status).toBe(200);
  return ChatDefaultsSchema.parse(await response.json());
}
const putNewChat = (baseRevision: number, selection: unknown) => send("PUT", "/api/chat/defaults/new-chat", { baseRevision, selection });
const putProject = (projectId: string, baseRevision: number, selection: unknown) =>
  send("PUT", `/api/chat/defaults/projects/${projectId}`, { baseRevision, selection });

/** Create a chat and admit turns through the real orchestrator, the way the composer sends them. */
async function chatWithTurns(id: string, projectId: string | undefined, turns: number) {
  await h.chats.create(h.owner(), { id, clientRequestId: `req_${id}`, title: "Chat", ...(projectId ? { projectId } : {}) });
  for (let index = 0; index < turns; index++) {
    const revision = (await h.chats.get(h.owner(), id))!.chat.revision;
    await orchestrator.admitTurn(principal, h.owner(), id, { clientRequestId: `req_${id}_${index}`, baseRevision: revision,
      selection: sol, interactionMode: "default", permissionMode: "supervised", parts: [{ type: "text", text: `turn ${index}` }] });
    await orchestrator.drain();
  }
}
const recalled = { selection: { ...sol, interactionMode: "default", permissionMode: "supervised" }, source: "recall" };

// Fault: an owner with no record reads an error or a missing revision instead of an empty record at revision 0.
it("reads an empty record for an owner who has set nothing", async () => {
  expect(await defaults()).toEqual({ revision: 0, newChat: null, projects: {} });
});

// Fault: the New chats default is not stored, not returned, or cannot be cleared.
it("stores, returns and clears the New chats default", async () => {
  const set = await putNewChat(0, opus);
  expect(set.status).toBe(200);
  expect(ChatDefaultsSchema.parse(await set.json())).toEqual({ revision: 1, newChat: opus, projects: {} });
  expect(await defaults()).toEqual({ revision: 1, newChat: opus, projects: {} });
  expect((await putNewChat(1, null)).status).toBe(200);
  expect(await defaults()).toEqual({ revision: 2, newChat: null, projects: {} });
});

// Fault: a write from a stale Settings view overwrites a newer default (lost update).
it("refuses a stale base revision with 409 and the current revision, leaving the record unchanged", async () => {
  await putNewChat(0, sol);
  const stale = await putNewChat(0, opus);
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ error: { code: "chat_conflict" }, currentRevision: 1 });
  const staleProject = await putProject("proj_a", 5, opus);
  expect(staleProject.status).toBe(409);
  expect(await defaults()).toEqual({ revision: 1, newChat: sol, projects: {} });
});

describe("project defaults", () => {
  // Fault: the first message of a new project chat does not remember the project's model.
  it("records the first turn's selection of a project chat as the project's recall", async () => {
    await chatWithTurns("chat_proj_first", "proj_a", 1);
    expect(await defaults()).toEqual({ revision: 1, newChat: null, projects: { proj_a: recalled } });
  });

  // Fault: later turns, or chats outside a project, write project defaults.
  it("ignores a second turn and chats without a project", async () => {
    await chatWithTurns("chat_proj_two", "proj_a", 1);
    const before = await defaults();
    await chatWithTurns("chat_proj_two_more", undefined, 2);
    const revision = (await h.chats.get(h.owner(), "chat_proj_two"))!.chat.revision;
    await orchestrator.admitTurn(principal, h.owner(), "chat_proj_two", { clientRequestId: "req_second", baseRevision: revision,
      selection: sol, interactionMode: "default", permissionMode: "supervised", parts: [{ type: "text", text: "again" }] });
    await orchestrator.drain();
    expect(await defaults()).toEqual(before);
  });

  // Fault: recall overwrites a default the owner chose in Settings.
  it("never lets a recall overwrite a Settings value", async () => {
    await putProject("proj_a", 0, opus);
    await chatWithTurns("chat_proj_setting", "proj_a", 1);
    expect(await defaults()).toEqual({ revision: 1, newChat: null, projects: { proj_a: { selection: opus, source: "setting" } } });
  });

  // Fault: a Settings write cannot replace a recall, or a cleared default lingers.
  it("lets a Settings write replace a recall and null clear it", async () => {
    await chatWithTurns("chat_proj_replace", "proj_a", 1);
    const replaced = await putProject("proj_a", 1, opus);
    expect(replaced.status).toBe(200);
    expect(await defaults()).toEqual({ revision: 2, newChat: null, projects: { proj_a: { selection: opus, source: "setting" } } });
    expect((await putProject("proj_a", 2, null)).status).toBe(200);
    expect(await defaults()).toEqual({ revision: 3, newChat: null, projects: {} });
    await chatWithTurns("chat_proj_after_clear", "proj_a", 1);
    expect((await defaults()).projects).toEqual({ proj_a: recalled });
  });

  // Fault: a recall rebinds or edits the chat that produced it.
  it("leaves the chat itself as admission wrote it", async () => {
    await chatWithTurns("chat_proj_untouched", "proj_a", 1);
    await chatWithTurns("chat_no_project_twin", undefined, 1);
    const [recalling, twin] = [(await h.chats.get(h.owner(), "chat_proj_untouched"))!, (await h.chats.get(h.owner(), "chat_no_project_twin"))!];
    expect(recalling.chat.revision).toBe(twin.chat.revision);
    expect(recalling.chat.currentSelection).toEqual(sol);
    expect(recalling.providerBinding).toMatchObject({ instanceId: "codex_default" });
  });

  // Fault: with the Studio flag off, admission starts writing defaults before the feature ships.
  it("records nothing while studio_v2_chat is off", async () => {
    vi.stubEnv("MATRIX_FLAGS", "");
    await chatWithTurns("chat_proj_flag_off", "proj_a", 1);
    const rows = await sql<{ count: number }>`SELECT count(*)::int AS count FROM chat_project_defaults`.execute(h.fixture.db);
    expect(rows.rows[0]?.count).toBe(0);
  });
});

describe("project cap", () => {
  /** Seed `count` entries for the owner, oldest first. */
  async function seed(count: number, source: "setting" | "recall") {
    await sql`INSERT INTO chat_default_records (owner_type, owner_id, revision) VALUES ('personal', ${ownerId}, 1)`.execute(h.fixture.db);
    await sql`INSERT INTO chat_project_defaults (owner_type, owner_id, project_id, selection, source, updated_at)
      SELECT 'personal', ${ownerId}, 'seed_' || lpad(n::text, 4, '0'), ${JSON.stringify(sol)}::jsonb, ${source},
        timestamptz '2026-12-01T00:00:00Z' + n * interval '1 second'
      FROM generate_series(1, ${count}) AS n`.execute(h.fixture.db);
  }

  // Fault: project entries grow without bound, or eviction drops a Settings value or the newest recall.
  it("evicts the oldest recall to make room, for a Settings write and for a new recall", async () => {
    await seed(CHAT_DEFAULTS_MAX_PROJECTS, "recall");
    expect((await putProject("proj_new_setting", 1, opus)).status).toBe(200);
    await chatWithTurns("chat_cap_recall", "proj_new_recall", 1);
    const projects = (await defaults()).projects;
    expect(Object.keys(projects)).toHaveLength(CHAT_DEFAULTS_MAX_PROJECTS);
    expect(projects.seed_0001).toBeUndefined();
    expect(projects.seed_0002).toBeUndefined();
    expect(projects.seed_0003).toBeDefined();
    expect(projects.proj_new_setting?.source).toBe("setting");
    expect(projects.proj_new_recall).toEqual(recalled);
  });

  // Fault: a full record of Settings values is silently evicted, or a recall blocks the chat's first message.
  it("refuses a new Settings entry when every entry is a setting, and admits the turn without a recall", async () => {
    await seed(CHAT_DEFAULTS_MAX_PROJECTS, "setting");
    const refused = await putProject("proj_over", 1, opus);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: "resource_unavailable" } });
    expect((await putProject("seed_0001", 1, opus)).status).toBe(200);
    await chatWithTurns("chat_cap_full", "proj_over", 1);
    expect((await h.chats.get(h.owner(), "chat_cap_full"))!.chat.messageCount).toBeGreaterThan(0);
    const projects = (await defaults()).projects;
    expect(Object.keys(projects)).toHaveLength(CHAT_DEFAULTS_MAX_PROJECTS);
    expect(projects.proj_over).toBeUndefined();
  });
});

// Fault: one owner reads or overwrites another owner's defaults.
it("keeps each owner's record separate", async () => {
  await putNewChat(0, opus);
  await putProject("proj_a", 1, opus);
  h.actAs("user_ws5_other");
  expect(await defaults()).toEqual({ revision: 0, newChat: null, projects: {} });
  expect((await putNewChat(0, sol)).status).toBe(200);
  expect((await putProject("proj_a", 1, null)).status).toBe(200);
  h.actAs(ownerId);
  expect(await defaults()).toEqual({ revision: 2, newChat: opus, projects: { proj_a: { selection: opus, source: "setting" } } });
});

// Fault: the routes serve or write while the Studio flag is off, or answer 404 so clients think nothing exists.
it("answers 503 on every route while studio_v2_chat is off", async () => {
  const app = new Hono();
  app.route("/", createChatDefaultsRoutes({ repository: new ChatDefaultsRepository(h.fixture.db as never),
    getPrincipal: () => principal, env: {} }));
  const call = (method: string, path: string) => app.request(path, { method,
    ...(method === "PUT" ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ baseRevision: 0, selection: null }) } : {}) });
  for (const [method, path] of [["GET", "/api/chat/defaults"], ["PUT", "/api/chat/defaults/new-chat"], ["PUT", "/api/chat/defaults/projects/proj_a"]] as const) {
    const response = await call(method, path);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "service_unavailable" } });
  }
});

// Fault: malformed input reaches the database, or a validation error leaks schema detail.
it("refuses invalid bodies and project ids with a generic 400", async () => {
  const cases = [
    await putNewChat(0, { instanceId: "codex_default" }),
    await putNewChat(-1, sol),
    await send("PUT", "/api/chat/defaults/new-chat", { baseRevision: 0, selection: sol, extra: true }),
    await send("PUT", "/api/chat/defaults/new-chat", "{not json"),
    await putProject("bad..id", 0, sol),
    await putProject("-starts-with-dash", 0, sol),
    await putProject("x".repeat(161), 0, sol),
  ];
  for (const response of cases) {
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid request" });
  }
  expect(await defaults()).toEqual({ revision: 0, newChat: null, projects: {} });
});

// Fault: an oversized body is buffered and parsed instead of refused at the limit.
it("refuses an oversized body with 413", async () => {
  const response = await send("PUT", "/api/chat/defaults/new-chat", { baseRevision: 0, selection: sol, pad: "x".repeat(20 * 1024) });
  expect(response.status).toBe(413);
});

// Fault (WS-15 D61 R4): the hosted app-session cookie switches computers between the client's preflight and the write,
// so a Settings save lands on another computer or owner. A guarded write names its target; the gateway checks it.
it("writes a guarded default only on the expected owner, machine and runtime slot", async () => {
  let identity: { machineId: string | null; runtimeSlot: string } = { machineId: "machine_alpha", runtimeSlot: "primary" };
  const app = new Hono();
  app.route("/", createChatDefaultsRoutes({ repository: new ChatDefaultsRepository(h.fixture.db as never),
    getPrincipal: () => principal, env: WS5_TEST_ENV, runtimeIdentity: () => identity,
    providerCatalog: { getCatalog: async () => chatDefaultsCatalog() } }));
  const target = { ownerId, machineId: "machine_alpha", runtimeSlot: "primary" };
  const selection = { instanceId: "codex_fixture", model: "gpt-5.6-sol" };
  const put = (path: string, body: unknown) => app.request(path, { method: "PUT",
    headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const revision = async () => ChatDefaultsSchema.parse(await (await app.request("/api/chat/defaults")).json()).revision;
  for (const path of ["/api/chat/defaults/new-chat", "/api/chat/defaults/projects/proj_guard"]) {
    for (const wrong of [{ ...target, ownerId: "user_someone_else" }, { ...target, machineId: "machine_beta" }, { ...target, runtimeSlot: "owned-2" }]) {
      const before = await revision();
      const refused = await put(path, { baseRevision: before, selection, expectedTarget: wrong });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ error: { code: "chat_unavailable" } });
      expect(await revision()).toBe(before);
    }
    expect((await put(path, { baseRevision: await revision(), selection, expectedTarget: { ...target, extra: 1 } })).status).toBe(400);
    expect((await put(path, { baseRevision: await revision(), selection, expectedTarget: target })).status).toBe(200);
    // Unguarded writers (Electron, SDK) keep their contract.
    expect((await put(path, { baseRevision: await revision(), selection: null })).status).toBe(200);
  }
  identity = { machineId: null, runtimeSlot: "primary" };
  const before = await revision();
  const unknown = await put("/api/chat/defaults/new-chat", { baseRevision: before, selection, expectedTarget: target });
  expect(unknown.status).toBe(503);
  expect(await revision()).toBe(before);
});

// Fault (D61): a direct SDK write saves a route Provider V3 does not offer, so every host skips it at resolve time and
// Settings shows a default that can never apply.
it("accepts only routes the owner's Provider V3 catalog offers, and fails closed without a catalog", async () => {
  const strict = chatDefaultsCatalog((catalog) => {
    catalog.instances[1]!.availability = "unavailable";
    catalog.instances[1]!.unavailabilityReason = "runtime_unavailable";
  });
  const reads: unknown[] = [];
  const app = new Hono();
  app.route("/", createChatDefaultsRoutes({ repository: new ChatDefaultsRepository(h.fixture.db as never),
    getPrincipal: () => principal, env: WS5_TEST_ENV,
    providerCatalog: { getCatalog: async (who) => { reads.push(who); return strict; } } }));
  const put = (path: string, selection: unknown, baseRevision = 0) => app.request(path, { method: "PUT",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ baseRevision, selection }) });
  for (const bad of [
    { instanceId: "missing_instance", model: "gpt-5.6-sol" },
    { instanceId: "claude_fixture", model: "claude-fable-9" },
    { instanceId: "claude_fixture", model: "claude-opus-5", options: [{ id: "effort", value: "turbo" }] },
    { instanceId: "claude_fixture", model: "claude-opus-5", options: [{ id: "speed", value: "low" }] },
    { instanceId: "claude_fixture", model: "claude-opus-5", interactionMode: "dream" },
  ]) {
    const response = await put("/api/chat/defaults/new-chat", bad);
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).not.toMatch(/claude-fable|missing_instance|catalog/i);
  }
  expect((await put("/api/chat/defaults/projects/proj_a", { instanceId: "missing_instance", model: "x" })).status).toBe(400);
  // A known route whose runtime is stopped right now can still be the default; hosts skip it until it runs.
  expect((await put("/api/chat/defaults/new-chat", { instanceId: "claude_fixture", model: "claude-opus-5",
    options: [{ id: "effort", value: "high" }] })).status).toBe(200);
  expect((await put("/api/chat/defaults/new-chat", null, 1)).status).toBe(200);
  expect(reads).toEqual([principal, principal, principal, principal, principal, principal, principal]);

  // Fault (WS-15 qualification): a boolean option saved as the string "false" passed the writer but no composer could
  // run it, while the native boolean the composer needs was refused. Both writes accept native booleans only.
  const withBoolean = chatDefaultsCatalog((catalog) => {
    catalog.instances[1]!.options.push({ id: "fast", label: "Fast", kind: "boolean", placement: "advanced", defaultValue: false });
  });
  const boolApp = new Hono();
  boolApp.route("/", createChatDefaultsRoutes({ repository: new ChatDefaultsRepository(h.fixture.db as never),
    getPrincipal: () => principal, env: WS5_TEST_ENV, providerCatalog: { getCatalog: async () => withBoolean } }));
  const boolPut = (path: string, value: unknown, baseRevision: number) => boolApp.request(path, { method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision, selection: { instanceId: "claude_fixture", model: "claude-opus-5", options: [{ id: "fast", value }] } }) });
  let current = ChatDefaultsSchema.parse(await (await boolApp.request("/api/chat/defaults")).json()).revision;
  for (const path of ["/api/chat/defaults/new-chat", "/api/chat/defaults/projects/proj_bool"]) {
    for (const value of [false, true]) {
      const response = await boolPut(path, value, current);
      expect(response.status).toBe(200);
      current = ChatDefaultsSchema.parse(await response.json()).revision;
    }
    for (const value of ["false", "true"]) expect((await boolPut(path, value, current)).status).toBe(400);
  }

  // Fault (WS-15 D61 R2 P3): a listed bot-only recipe route (supports.rootChat false) was accepted as a default, but no
  // composer can start a Chat on it.
  const botOnly = chatDefaultsCatalog((catalog) => { catalog.instances[0]!.supports.rootChat = false; });
  const botApp = new Hono();
  botApp.route("/", createChatDefaultsRoutes({ repository: new ChatDefaultsRepository(h.fixture.db as never),
    getPrincipal: () => principal, env: WS5_TEST_ENV, providerCatalog: { getCatalog: async () => botOnly } }));
  const botPut = (path: string, baseRevision: number) => botApp.request(path, { method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision, selection: { instanceId: "codex_fixture", model: "gpt-5.6-sol" } }) });
  for (const path of ["/api/chat/defaults/new-chat", "/api/chat/defaults/projects/proj_bot"]) expect((await botPut(path, current)).status).toBe(400);

  const unwired = new Hono();
  unwired.route("/", createChatDefaultsRoutes({ repository: new ChatDefaultsRepository(h.fixture.db as never),
    getPrincipal: () => principal, env: WS5_TEST_ENV }));
  expect((await unwired.request("/api/chat/defaults/new-chat", { method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: 2, selection: { instanceId: "claude_fixture", model: "claude-opus-5" } }) })).status).toBe(503);
});
