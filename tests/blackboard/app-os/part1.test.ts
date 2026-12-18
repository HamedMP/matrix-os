// Spec 2797 → Data layer → Operations to add (B1: apps, chats, agents,
// notifications, usage). Faults caught: an operation whose declared shape
// differs from what its backing module really returns (a binding then draws
// the wrong thing), an input that accepts unknown keys, a read that ignores the
// view's declared scopes, a native field such as a working folder leaking into
// a row, another owner's agent being stopped, and a backing error reaching the
// client with its detail.
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { APP_OS_OPERATIONS, APP_OS_PART1_OPERATIONS, requiredAppOsScope, type AppOsOperationName } from "@matrix-os/contracts/app-os";
import { parseShape, valueMatchesShape } from "@matrix-os/contracts/blackboard";
import { createHistoryReports } from "@matrix-os/contracts/ai-usage";
import { createBlackboardOps, type BlackboardOpsDeps } from "../../../packages/gateway/src/blackboard/ops/index.js";
import { appsFromHome } from "../../../packages/gateway/src/blackboard/ops/apps.js";
import { notificationsFromDb } from "../../../packages/gateway/src/blackboard/ops/notifications.js";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../../packages/gateway/src/notifications/schema.js";
import { createNotificationRepository } from "../../../packages/gateway/src/notifications/repository.js";
import { createBlockCatalog, validateView } from "../../../packages/gateway/src/blackboard/validate.js";
import { ctx, harness, OTHER, OWNER, viewUsing, type Harness } from "./setup.js";

const PART1 = Object.keys(APP_OS_PART1_OPERATIONS) as AppOsOperationName[];
const CHAT = "chat_one";
const NOW = "2026-12-16T10:00:00.000Z";

function shapeOf(name: AppOsOperationName) {
  const shape = APP_OS_OPERATIONS[name].shape;
  if (!shape) throw new Error(`${name} declares no shape`);
  return parseShape(shape);
}

function chatRecord(overrides: Record<string, unknown> = {}) {
  return {
    chat: {
      id: CHAT, ownerScope: { type: "personal", ownerId: OWNER }, title: "Plan the week", lifecycle: "active",
      attention: "approval_required", revision: 7, messageCount: 3, lastMessagePreview: "Shall I book it?",
      currentSelection: { instanceId: "inst_1", model: "model-a" }, createdAt: NOW, updatedAt: NOW, activityAt: NOW,
      ...overrides,
    },
    activeRun: { runId: "run_1", status: "waiting_for_approval" },
    providerBinding: { instanceId: "inst_1", cwd: "/home/matrix/secret" },
  };
}

function chatDetail() {
  return {
    record: chatRecord(),
    messages: [
      { id: "msg_1", chatId: CHAT, seq: 1, role: "user", state: "committed", parts: [{ type: "text", text: "Book a table" }], createdAt: NOW },
      { id: "msg_2", chatId: CHAT, seq: 2, role: "assistant", state: "committed", parts: [{ type: "text", text: "Shall I " }, { type: "text", text: "book it?" }], createdAt: NOW },
    ],
    turns: [],
    runs: [{ id: "run_1", chatId: CHAT, turnId: "cturn_1", selection: { instanceId: "inst_1", model: "model-a" }, interactionMode: "plan", permissionMode: "supervised" }],
    activities: [],
  };
}

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: "sess_one", kind: "agent", agent: "codex", projectSlug: "matrix", ownerId: OWNER,
    runtime: { type: "zellij", status: "running", zellijSession: "secret-session" },
    transcriptPath: "/home/matrix/home/system/sessions/sess_one.jsonl", attachedClients: 1, writeMode: "owner",
    startedAt: NOW, lastActivityAt: NOW, ...overrides,
  };
}

function fakeDeps(): Required<Omit<BlackboardOpsDeps, "permissions" | "log">> {
  return {
    apps: { list: vi.fn(async () => [{ slug: "notes", name: "Notes", description: "Jot things", category: "productivity" }]) },
    chats: {
      list: vi.fn(async () => ({ items: [chatRecord()] })),
      getDetail: vi.fn(async (_owner: unknown, chatId: string) => (chatId === CHAT ? chatDetail() : null)),
      admitTurn: vi.fn(async () => ({ turn: { id: "cturn_2" } })),
      submitApproval: vi.fn(async () => ({ approvalId: "ap_1", decision: "approve", submission: "accepted" })),
    } as never,
    agents: {
      listSessions: vi.fn(async () => ({ ok: true, sessions: [session(), session({ id: "sess_shell", kind: "shell", agent: undefined })], nextCursor: null })),
      getSession: vi.fn(async (id: string) => (id === "sess_one" ? { ok: true, session: session() } : id === "sess_other" ? { ok: true, session: session({ id, ownerId: OTHER }) } : { ok: false, status: 404, error: { code: "not_found", message: "x" } })),
      startSession: vi.fn(async () => ({ ok: true, status: 201, session: session({ id: "sess_new" }) })),
      stopSession: vi.fn(async () => ({ ok: true, session: session({ runtime: { type: "zellij", status: "exited" } }) })),
    } as never,
    agentEvents: { subscribe: vi.fn() } as never,
    notifications: { listOpen: vi.fn(async () => []) },
    usage: { read: vi.fn(async () => ({ history: { reports: [] } })) },
  };
}

describe("App OS operations, part 1: contracts", () => {
  it("registers every part 1 operation with the scope and kind the spec names", () => {
    expect(PART1.sort()).toEqual([
      "agents.events", "agents.list", "agents.start", "agents.stop", "apps.list", "apps.open",
      "chats.approve", "chats.list", "chats.send", "chats.stream",
      "notifications.events", "notifications.list", "usage.summary",
    ]);
    const scopes = Object.fromEntries(PART1.map((name) => [name, APP_OS_OPERATIONS[name].scope]));
    expect(scopes).toEqual({
      "apps.list": null, "apps.open": null, "chats.list": "chats.read", "chats.stream": "chats.read",
      "chats.send": "chats.send", "chats.approve": "chats.approve", "agents.list": null, "agents.events": null,
      "agents.start": "agents.run", "agents.stop": "agents.run", "notifications.list": null,
      "notifications.events": null, "usage.summary": null,
    });
    for (const name of ["chats.stream", "agents.events", "notifications.events"] as const) expect(APP_OS_OPERATIONS[name].kind).toBe("subscribe");
    expect(APP_OS_OPERATIONS["apps.open"].target).toBe("host");
    for (const name of PART1) {
      expect(() => shapeOf(name), name).not.toThrow();
      expect(requiredAppOsScope(name, {})).toBe(APP_OS_OPERATIONS[name].scope);
    }
  });

  it("accepts exact inputs and refuses unknown keys", () => {
    const inputs: Record<string, object> = {
      "apps.list": {}, "apps.open": { slug: "notes" }, "chats.list": { limit: 20, lifecycle: "active" },
      "chats.stream": { chatId: CHAT }, "chats.send": { chatId: CHAT, text: "Hi" },
      "chats.approve": { chatId: CHAT, runId: "run_1", approvalId: "ap_1", decision: "approve" },
      "agents.list": { status: "running" }, "agents.events": {}, "agents.start": { agent: "codex", prompt: "Fix it" },
      "agents.stop": { id: "sess_one" }, "notifications.list": { limit: 10 }, "notifications.events": {},
      "usage.summary": { days: "30", metric: "tokens" },
    };
    for (const name of PART1) {
      const schema = APP_OS_OPERATIONS[name].input;
      expect(schema.safeParse(inputs[name]).success, name).toBe(true);
      expect(schema.safeParse({ ...inputs[name], extra: 1 }).success, name).toBe(false);
    }
    expect(APP_OS_OPERATIONS["apps.open"].input.safeParse({ slug: "../etc" }).success).toBe(false);
    expect(APP_OS_OPERATIONS["chats.send"].input.safeParse({ chatId: CHAT, text: "x".repeat(8_001) }).success).toBe(false);
    expect(APP_OS_OPERATIONS["chats.approve"].input.safeParse({ chatId: CHAT, runId: "run_1", approvalId: "ap_1", decision: "always" }).success).toBe(false);
  });
});

describe("App OS operations, part 1: handlers", () => {
  let h: Harness;
  let deps: ReturnType<typeof fakeDeps>;
  let home: string;

  beforeEach(async () => {
    h = await harness();
    deps = fakeDeps();
    home = await mkdtemp(join(tmpdir(), "bb-ops-"));
  });
  afterEach(async () => {
    await h.destroy();
    await rm(home, { recursive: true, force: true });
  });

  const ops = (overrides: Partial<BlackboardOpsDeps> = {}) => createBlackboardOps({ permissions: h.permissions, ...deps, log: { warn: vi.fn() }, ...overrides });
  const allReads = () => viewUsing(h.repository, { sources: {
    apps: { op: "apps.list" }, chats: { op: "chats.list" }, agents: { op: "agents.list" },
    notices: { op: "notifications.list" }, usage: { op: "usage.summary" },
  } });

  it("apps.list returns the real app list in its declared shape", async () => {
    await mkdir(join(home, "apps"), { recursive: true });
    await writeFile(join(home, "apps", "notes.html"), "<html></html>");
    const view = await allReads();
    const reply = await ops({ apps: appsFromHome(home) }).call("apps.list", {}, ctx(view));
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(reply.result).toEqual([expect.objectContaining({ slug: "notes" })]);
    expect(valueMatchesShape(reply.result, shapeOf("apps.list"))).toBe(true);
    expect(Object.keys((reply.result as object[])[0]!).sort()).toEqual(["category", "description", "name", "slug"]);
  });

  it("apps.open accepts an installed app and refuses one that is not", async () => {
    const view = await viewUsing(h.repository, { actions: { open: { op: "apps.open", input: { slug: "notes" } } } });
    expect(await ops().call("apps.open", { slug: "notes" }, ctx(view))).toEqual({ ok: true, result: { ok: true } });
    const missing = await ops().call("apps.open", { slug: "ghost" }, ctx(view));
    expect(missing.ok ? null : missing.error.code).toBe("not_found");
  });

  it("chats.list projects Chat records to flat rows in the declared shape", async () => {
    const view = await allReads();
    const reply = await ops().call("chats.list", { limit: 20 }, ctx(view));
    if (!reply.ok) throw new Error(reply.error.code);
    expect(reply.result).toEqual([{
      id: CHAT, title: "Plan the week", preview: "Shall I book it?", lifecycle: "active", attention: "approval_required",
      status: "waiting_for_approval", messageCount: 3, updatedAt: NOW,
    }]);
    expect(valueMatchesShape(reply.result, shapeOf("chats.list"))).toBe(true);
    expect(JSON.stringify(reply.result)).not.toContain("/home/matrix");
    expect(deps.chats.list).toHaveBeenCalledWith({ type: "personal", ownerId: OWNER }, { limit: 20 });
  });

  it("refuses a read whose scope the view does not declare", async () => {
    const view = await viewUsing(h.repository, { sources: { apps: { op: "apps.list" } } });
    const reply = await ops().call("chats.list", {}, ctx(view));
    expect(reply).toEqual({ ok: false, error: { code: "undeclared", message: expect.any(String), scope: "chats.read" } });
    expect(deps.chats.list).not.toHaveBeenCalled();
  });

  it("refuses a view of another owner as not found", async () => {
    const view = await allReads();
    const reply = await ops().call("apps.list", {}, ctx(view, OTHER));
    expect(reply.ok ? null : reply.error.code).toBe("not_found");
  });

  it("chats.stream opens with a bounded snapshot of messages in the declared shape", async () => {
    const view = await viewUsing(h.repository, { sources: { thread: { op: "chats.stream", input: { chatId: CHAT } } } });
    const events: unknown[] = [];
    const opened = await ops().open("chats.stream", { chatId: CHAT }, ctx(view), { event: (event) => events.push(event), close: vi.fn() });
    expect(opened.ok).toBe(true);
    expect(events).toEqual([{ type: "snapshot", messages: [
      { id: "msg_1", chatId: CHAT, role: "user", text: "Book a table", at: NOW },
      { id: "msg_2", chatId: CHAT, role: "assistant", text: "Shall I book it?", at: NOW },
    ] }]);
    expect(valueMatchesShape(events[0], shapeOf("chats.stream"))).toBe(true);
    const missing = await ops().open("chats.stream", { chatId: "chat_ghost" }, ctx(view), { event: vi.fn(), close: vi.fn() });
    expect(missing.ok ? null : missing.error.code).toBe("not_found");
  });

  it("chats.send uses the Chat's own model and modes and returns the turn", async () => {
    const view = await viewUsing(h.repository, { actions: { send: { op: "chats.send", input: { chatId: CHAT } } } });
    await h.permissions.grant(OWNER, view, "chats.send", h.permissions.installation(OWNER, view));
    const reply = await ops().call("chats.send", { chatId: CHAT, text: "Yes please", requestId: "req_abc" }, ctx(view));
    expect(reply).toEqual({ ok: true, result: { turnId: "cturn_2" } });
    expect(valueMatchesShape((reply as { result: unknown }).result, shapeOf("chats.send"))).toBe(true);
    const [, owner, chatId, request] = vi.mocked(deps.chats.admitTurn).mock.calls[0] as unknown as [unknown, unknown, string, Record<string, unknown>];
    expect([owner, chatId]).toEqual([{ type: "personal", ownerId: OWNER }, CHAT]);
    expect(request).toEqual({
      clientRequestId: "req_abc", baseRevision: 7, parts: [{ type: "text", text: "Yes please" }],
      selection: { instanceId: "inst_1", model: "model-a" }, interactionMode: "plan", permissionMode: "supervised",
    });
  });

  it("agents.list lists agent sessions only, with status, in the declared shape", async () => {
    const view = await allReads();
    const reply = await ops().call("agents.list", {}, ctx(view));
    if (!reply.ok) throw new Error(reply.error.code);
    expect(reply.result).toEqual([{ id: "sess_one", agent: "codex", status: "running", project: "matrix", startedAt: NOW, lastActivityAt: NOW }]);
    expect(valueMatchesShape(reply.result, shapeOf("agents.list"))).toBe(true);
    expect(JSON.stringify(reply.result)).not.toContain("secret");
  });

  it("agents.events projects terminal frames: status only, no folders or messages", async () => {
    const view = await viewUsing(h.repository, { sources: { activity: { op: "agents.events" } } });
    let subscriber: { send(frame: unknown): void; close(): void } | null = null;
    const subscription = { touch: vi.fn(), close: vi.fn(), markSeen: vi.fn() };
    const agentEvents = { subscribe: vi.fn((next: typeof subscriber) => { subscriber = next; return subscription; }) };
    const events: unknown[] = [];
    const close = vi.fn();
    const ref = { workspaceId: "main", tabId: "t1" };
    const opened = await ops({ agentEvents: agentEvents as never }).open("agents.events", {}, ctx(view), { event: (event) => events.push(event), close });
    expect(opened.ok).toBe(true);
    subscriber!.send({ type: "snapshot", seq: 1, tabs: [
      { ref, name: "codex", cwd: "/home/matrix/private", state: "live", agentStatus: "working", statusMessage: "reading secrets.env" },
      { ref: { workspaceId: "main", tabId: "t2" }, name: "zsh", cwd: "/tmp", state: "live" },
    ] });
    subscriber!.send({ type: "heartbeat", seq: 2 });
    subscriber!.send({ type: "event", seq: 3, event: { kind: "status", ref, status: "done", message: "wrote the key" } });
    subscriber!.send({ type: "event", seq: 4, event: { kind: "removed", ref } });
    expect(events).toEqual([
      { type: "snapshot", agents: [{ id: "main:t1", name: "codex", state: "live", status: "working" }] },
      { type: "changed", agent: { id: "main:t1", name: "codex", state: "live", status: "done" } },
      { type: "removed", id: "main:t1" },
    ]);
    for (const event of events) expect(valueMatchesShape(event, shapeOf("agents.events"))).toBe(true);
    expect(JSON.stringify(events)).not.toMatch(/private|secrets|key/);
    subscriber!.send({ type: "shutdown", seq: 5 });
    expect(close).toHaveBeenCalledWith("unavailable");
    if (opened.ok) opened.close();
    expect(subscription.close).toHaveBeenCalled();
  });

  it("agents.stop refuses a session of another owner as not found", async () => {
    const view = await viewUsing(h.repository, { actions: { stop: { op: "agents.stop" } } });
    await h.permissions.grant(OWNER, view, "agents.run", h.permissions.installation(OWNER, view));
    const reply = await ops().call("agents.stop", { id: "sess_other" }, ctx(view));
    expect(reply.ok ? null : reply.error.code).toBe("not_found");
    expect(deps.agents.stopSession).not.toHaveBeenCalled();
    expect(await ops().call("agents.stop", { id: "sess_one" }, ctx(view))).toEqual({ ok: true, result: { ok: true } });
  });

  it("notifications.list reads open notices from the notifications store in the declared shape", async () => {
    const pglite = await KyselyPGlite.create();
    const db = new Kysely<NotificationDatabase>({ dialect: pglite.dialect });
    try {
      await bootstrapNotificationDatabase(db);
      const created = new Date(Date.now() - 1_000);
      await createNotificationRepository(db, OWNER).insert({
        dedupeKey: "d1", kind: "approval", source: "canonical_chat", ref: "r1", chatId: CHAT, runId: "run_1",
        createdAt: created, expiresAt: new Date(Date.now() + 3_600_000),
      } as never);
      await createNotificationRepository(db, OTHER).insert({
        dedupeKey: "d2", kind: "run_failed", source: "canonical_chat", ref: "r2", chatId: "chat_x", runId: "run_2",
        createdAt: created, expiresAt: new Date(Date.now() + 3_600_000),
      } as never);
      const view = await allReads();
      const reply = await ops({ notifications: notificationsFromDb(db, OWNER) }).call("notifications.list", {}, ctx(view));
      if (!reply.ok) throw new Error(reply.error.code);
      expect(reply.result).toEqual([expect.objectContaining({ kind: "approval", chatId: CHAT, urgency: "high", at: created.toISOString() })]);
      expect(valueMatchesShape(reply.result, shapeOf("notifications.list"))).toBe(true);
    } finally {
      await db.destroy();
    }
  });

  it("usage.summary turns the usage history into daily rows per agent in the declared shape", async () => {
    const builder = createHistoryReports("2026-12-10T00:00:00.000Z", "UTC", new Date(NOW));
    builder.push({ id: "e1", session: "s1", agent: "claude", model: "m", timestamp: "2026-12-15T09:00:00.000Z", input: 100, cachedInput: 0, cacheWrite: 0, output: 50 });
    const history = { read: vi.fn(async () => ({ version: 1, events: [], issues: 0, history: { timeZone: "UTC", reports: builder.finish(), coverage: {} } })) };
    const view = await allReads();
    const reply = await ops({ usage: history }).call("usage.summary", { days: "7" }, ctx(view));
    if (!reply.ok) throw new Error(reply.error.code);
    const rows = reply.result as Array<{ date: string; amount: number; kind: string }>;
    expect(rows).toHaveLength(14);
    expect(rows).toContainEqual({ date: "2026-12-15", amount: 150, kind: "claude" });
    expect(valueMatchesShape(rows, shapeOf("usage.summary"))).toBe(true);
  });

  // Faults: one report of "All available history" longer than 400 days failing
  // the whole read, so the Settings view's spend card says "could not load".
  it("usage.summary still answers when the full history is longer than 400 days", async () => {
    const builder = createHistoryReports("2024-01-02T00:00:00.000Z", "UTC", new Date(NOW));
    builder.push({ id: "e1", session: "s1", agent: "codex", model: "m", timestamp: "2026-12-15T09:00:00.000Z", input: 10, cachedInput: 0, cacheWrite: 0, output: 5 });
    const history = { read: vi.fn(async () => ({ version: 1, events: [], issues: 0, history: { timeZone: "UTC", reports: builder.finish(), coverage: {} } })) };
    const view = await allReads();
    const reply = await ops({ usage: history }).call("usage.summary", { days: "30", metric: "tokens" }, ctx(view));
    if (!reply.ok) throw new Error(reply.error.code);
    expect(reply.result).toContainEqual({ date: "2026-12-15", amount: 15, kind: "codex" });
  });

  // Fault: a runtime without the usage history (it is off unless enabled)
  // drawing an error where the block's empty state belongs.
  it("usage.summary answers no rows on a runtime without usage history", async () => {
    const view = await allReads();
    expect(await ops({ usage: undefined }).call("usage.summary", { days: "30", metric: "usd" }, ctx(view))).toEqual({ ok: true, result: [] });
  });

  it("answers unavailable without a backing module, and never leaks a backing error", async () => {
    const view = await allReads();
    const missing = await ops({ apps: undefined }).call("apps.list", {}, ctx(view));
    expect(missing.ok ? null : missing.error.code).toBe("unavailable");
    const warn = vi.fn();
    const failing = createBlackboardOps({ permissions: h.permissions, ...deps, log: { warn },
      apps: { list: async () => { throw new Error("EACCES /home/matrix/home/apps at 10.0.0.1"); } } });
    const reply = await failing.call("apps.list", {}, ctx(view));
    expect(reply).toEqual({ ok: false, error: { code: "unavailable", message: "This is unavailable right now" } });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("/home/matrix");
  });

  it("refuses unknown operations, invalid inputs and the wrong kind", async () => {
    const view = await allReads();
    const ops1 = ops();
    expect((await ops1.call("apps.delete", {}, ctx(view))).ok).toBe(false);
    const invalid = await ops1.call("chats.list", { limit: 1_000 }, ctx(view));
    expect(invalid.ok ? null : invalid.error.code).toBe("invalid_request");
    const wrongKind = await ops1.call("agents.events", {}, ctx(view));
    expect(wrongKind.ok ? null : wrongKind.error.code).toBe("invalid_request");
  });
});

describe("App OS operations, part 1: bindings", () => {
  const catalog = createBlockCatalog();
  const view = (bind: Record<string, string>) => ({
    id: "view_01JF9M4T", kind: "app" as const, name: "Agents", apps: [],
    sources: { agents: { op: "agents.list" }, usage: { op: "usage.summary" } },
    root: { id: "n_root", type: "layout.grid", props: { columns: 12 }, children: [
      { id: "n_stat", type: "stat.trend", layout: { span: 12 }, props: { label: "Usage" }, bind },
    ] },
  });

  it("refuses a binding to the wrong shape, naming the rule", () => {
    const issues = validateView(view({ value: "agents | count", series: "agents" }), { catalog, author: "owner" });
    expect(issues).toContainEqual(expect.objectContaining({ rule: "binding-shape", kind: "hard", nodeId: "n_stat" }));
  });

  it("accepts a binding whose operation output fits", () => {
    const issues = validateView(view({ value: "agents | count", series: "usage | bucket:day,date | sum:amount" }), { catalog, author: "owner" });
    expect(issues.filter((issue) => issue.rule === "binding-shape")).toEqual([]);
  });
});
