import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RUN_POLICY_MEDIA_TYPE, MID_TASK_SWITCH_PREFERENCE } from "@matrix-os/contracts/ai-accounts";
import { registerStudioLifecycleRoutes } from "../../../packages/gateway/src/lifecycle/register.js";
import { AccountPoolRepository } from "../../../packages/gateway/src/ai-accounts/repository.js";
import { SwitchEventRepository, createAccountSwitcher, createSwitchRoutes } from "../../../packages/gateway/src/ai-accounts/switch-events.js";

// Spec 2792 LC-19 (E4), real SQL via PGlite. User outcome: at a limit the
// session moves to the next eligible account once, the owner can Undo, and a
// replayed signal never switches twice. Faults caught: a double switch on a
// gateway restart, a switch onto a personal subscription, a switch while the
// auto-switch flag is off, undoing an event that was not a switch.
let db: Kysely<any>;
let nativeSchema: string | undefined;
const nativeUrl = process.env.MATRIX_TEST_POSTGRES_URL;
let pool: AccountPoolRepository;
let events: SwitchEventRepository;
beforeEach(async () => {
  if (nativeUrl) {
    const address = new URL(nativeUrl);
    if (!["127.0.0.1", "localhost"].includes(address.hostname) || !address.pathname.includes("test")) {
      throw new Error("Disposable loopback PostgreSQL is required");
    }
    nativeSchema = "account_switch_" + randomUUID().replaceAll("-", "");
    // Both unqualified SQL and Kysely use the same schema on each native connection.
    db = new Kysely<any>({ dialect: new PostgresDialect({
      pool: new pg.Pool({ connectionString: nativeUrl, options: `-c search_path=${nativeSchema}`,
        max: 3, connectionTimeoutMillis: 5_000, statement_timeout: 5_000 }),
    }) });
    await sql`CREATE SCHEMA ${sql.id(nativeSchema)}`.execute(db);
  } else {
    const pglite = await KyselyPGlite.create();
    db = new Kysely<any>({ dialect: pglite.dialect });
  }
  pool = new AccountPoolRepository(db);
  events = new SwitchEventRepository(db);
  await pool.bootstrap();
  await events.bootstrap();
  await pool.update({
    harness: "claude", onLimit: "switch", autoContinue: false, baseRevision: 0,
    members: [
      { accountRef: "max", label: "Ava Max", provider: "anthropic", kind: "personal_subscription", enabled: true },
      { accountRef: "pro", label: "Ava Pro", provider: "anthropic", kind: "personal_subscription", enabled: true },
      { accountRef: "team", label: "Team seat", provider: "anthropic", kind: "team_seat", enabled: true },
    ],
  });
});
afterEach(async () => {
  try {
    if (nativeSchema) await sql`DROP SCHEMA ${sql.id(nativeSchema)} CASCADE`.execute(db);
  } finally {
    await db?.destroy();
  }
});

const signal = async (limitEventId: string) => ({
  sessionRef: "session/abc", harness: "claude" as const, memberId: (await pool.get("claude")).members[0]!.id,
  limitEventId, window: "5h" as const, resetsAt: "2026-12-08T08:00:00.000Z", model: "claude-opus-5", observedAt: "2026-12-08T03:00:00.000Z",
});

describe("account switching", () => {
  it("skips personal subscriptions, records once, and replays the same decision", async () => {
    const switcher = createAccountSwitcher({ homePath: "/tmp/ws15-unused", pool: async () => pool, events: async () => events, env: { MATRIX_FLAGS: "all" } });
    const input = await signal("11111111-1111-4111-8111-111111111111");
    const first = await switcher.onLimitSignal(input);
    expect(first).toMatchObject({ outcome: "asked", fromLabel: "Ava Max", window: "5h", toLabel: "Team seat", model: "claude-opus-5" });
    const replay = await switcher.onLimitSignal(input);
    expect(replay.id).toBe(first.id);
    expect(await events.recent()).toHaveLength(1);
  });

  it("resumes the same model once through the verified runtime after explicit mid-task opt-in", async () => {
    const current = await pool.get("claude");
    const ordered = await pool.update({ ...current, baseRevision: current.revision, midTaskAutoSwitch: true, members: [
      { accountRef: "earlier", label: "Earlier team seat", provider: "anthropic", kind: "team_seat", enabled: true },
      ...current.members.slice(0, 2),
      { accountRef: "paid", label: "Paid key", provider: "anthropic", kind: "api_key", enabled: true },
      current.members[2]!,
    ] });
    const input = { ...await signal("15111111-1111-4111-8111-111111111111"), memberId: current.members[0]!.id };
    expect(ordered.members[1]?.id).toBe(input.memberId);
    const execute = vi.fn(async () => true);
    const switcher = createAccountSwitcher({ homePath: "/tmp/unused", pool: async () => pool, events: async () => events,
      env: { MATRIX_FLAGS: "all" }, now: () => new Date("2026-12-08T04:00:00Z") });
    const result = await switcher.onLimitSignal(input, execute);
    expect(result).toMatchObject({ outcome: "switched", toMemberId: current.members[2]!.id, toLabel: "Team seat" });
    expect(execute).toHaveBeenCalledExactlyOnceWith({
      eventId: result.id, sessionRef: input.sessionRef, mode: "switch", fromHarness: "claude",
      targetHarness: "claude", memberId: current.members[2]!.id, model: input.model, accountRef: "team", accountKind: "team_seat",
    });
    expect(await switcher.onLimitSignal(input, execute)).toMatchObject({ id: result.id, outcome: "switched" });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(await events.recent()).toHaveLength(1);
  });

  it("hands off to the first eligible member of the next harness and records success after launch", async () => {
    const current = await pool.get("claude");
    await pool.update({ ...current, baseRevision: current.revision, onLimit: "handoff", midTaskAutoSwitch: true });
    const next = await pool.update({ harness: "codex", onLimit: "ask", autoContinue: false, baseRevision: 0,
      members: [
        { accountRef: "personal", label: "Personal", provider: "openai", kind: "personal_subscription", enabled: true },
        { accountRef: "disabled", label: "Disabled", provider: "openai", kind: "team_seat", enabled: false },
        { accountRef: "team", label: "Codex Team", provider: "openai", kind: "team_seat", enabled: true },
      ] });
    const input = await signal("15222222-2222-4222-8222-222222222222");
    const execute = vi.fn(async () => {
      expect((await events.recent())[0]?.outcome).toBe("asked");
      return true;
    });
    const switcher = createAccountSwitcher({ homePath: "/tmp/unused", pool: async () => pool, events: async () => events,
      env: { MATRIX_FLAGS: "all" }, now: () => new Date("2026-12-08T04:00:00Z") });
    const result = await switcher.onLimitSignal(input, execute);
    expect(result).toMatchObject({ outcome: "handoff", toLabel: "Codex Team", toMemberId: next.members[2]!.id });
    expect(execute).toHaveBeenCalledExactlyOnceWith({
      eventId: result.id, sessionRef: input.sessionRef, mode: "handoff", fromHarness: "claude",
      targetHarness: "codex", memberId: next.members[2]!.id, accountRef: "team", accountKind: "team_seat",
    });
    expect((await events.recent())[0]).toMatchObject({ outcome: "handoff" });
  });

  it.each([
    { onLimit: "ask" as const, optIn: true, flags: "all", invoked: false },
    { onLimit: "switch" as const, optIn: false, flags: "all", invoked: false },
    { onLimit: "switch" as const, optIn: true, flags: "all,-account_pool_autoswitch", invoked: false },
    { onLimit: "switch" as const, optIn: true, flags: "all", invoked: true },
  ])("keeps the run paused when switching is refused ($onLimit, $optIn, $flags)", async ({ onLimit, optIn, flags, invoked }) => {
    const current = await pool.get("claude");
    await pool.update({ ...current, baseRevision: current.revision, onLimit, midTaskAutoSwitch: optIn });
    const execute = vi.fn(async () => false);
    const switcher = createAccountSwitcher({ homePath: "/tmp/unused", pool: async () => pool, events: async () => events,
      env: { MATRIX_FLAGS: flags }, now: () => new Date("2026-12-08T04:00:00Z") });
    expect((await switcher.onLimitSignal(await signal("15333333-3333-4333-8333-333333333333"), execute)).outcome).toBe("asked");
    expect(execute).toHaveBeenCalledTimes(invoked ? 1 : 0);
  });

  it("reserves one launch across concurrent signals and recovers a lost reply from a durable receipt", async () => {
    const current = await pool.get("claude");
    await pool.update({ ...current, baseRevision: current.revision, midTaskAutoSwitch: true });
    const input = await signal("15444444-4444-4444-8444-444444444444");
    let launched: () => void = () => undefined;
    let loseReply: () => void = () => undefined;
    const starting = new Promise<void>(resolve => { launched = resolve; });
    const lost = new Promise<void>(resolve => { loseReply = resolve; });
    const execute = Object.assign(vi.fn(async () => {
      launched();
      await lost;
      throw new Error("lost acknowledgement");
    }), { reconcile: vi.fn(async () => false) });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const capture = vi.fn();
    const switcher = createAccountSwitcher({ homePath: "/tmp/unused", pool: async () => pool, events: async () => events, capture,
      env: { MATRIX_FLAGS: "all" }, now: () => new Date("2026-12-08T04:00:00Z") });
    try {
      const first = switcher.onLimitSignal(input, execute);
      await starting;
      const duplicate = await switcher.onLimitSignal(input, execute);
      expect(duplicate.outcome).toBe("asked");
      expect(await switcher.getResumeOffer(duplicate.id)).toBeNull();
      loseReply();
      expect((await first).outcome).toBe("asked");
      expect(execute).toHaveBeenCalledTimes(1);
      expect(capture).not.toHaveBeenCalled();
      execute.reconcile.mockResolvedValue(true);
      expect(await switcher.onLimitSignal(input, execute)).toMatchObject({ id: duplicate.id, outcome: "switched" });
      expect(execute).toHaveBeenCalledTimes(1);
      expect(capture).toHaveBeenCalledExactlyOnceWith("ai_account_switched", expect.objectContaining({ outcome: "switched" }));
    } finally {
      loseReply();
      warn.mockRestore();
    }
  });

  it("clears affirmative mid-task consent when an older client changes policy or turns off switching", async () => {
    const current = await pool.get("claude");
    expect(current.midTaskAutoSwitch).toBe(false);
    const chosen = await pool.update({ ...current, baseRevision: current.revision, midTaskAutoSwitch: true });
    expect(chosen.midTaskAutoSwitch).toBe(true);
    const legacy = await pool.update({ ...chosen, baseRevision: chosen.revision, onLimit: "handoff", midTaskAutoSwitch: undefined });
    expect(legacy.midTaskAutoSwitch).toBe(false);
    const restored = await pool.update({ ...legacy, baseRevision: legacy.revision, midTaskAutoSwitch: true });
    const stopped = await pool.update({ ...restored, baseRevision: restored.revision, onLimit: "ask" });
    expect(stopped.midTaskAutoSwitch).toBe(false);
  });

  it("leaves the run paused if the owner turns switching off before dispatch", async () => {
    const current = await pool.get("claude");
    const chosen = await pool.update({ ...current, baseRevision: current.revision, midTaskAutoSwitch: true });
    let switches = 0;
    const execute = vi.fn(async () => true);
    const switcher = createAccountSwitcher({ homePath: "/tmp/unused", pool: async () => pool, events: async () => events,
      env: {}, now: () => new Date("2026-12-08T04:00:00Z"),
      async flagOn(name) {
        if (name === "account_pool_autoswitch" && ++switches === 2) {
          await pool.update({ ...chosen, baseRevision: chosen.revision, onLimit: "ask" });
        }
        return true;
      },
    });
    const result = await switcher.onLimitSignal(await signal("15666666-6666-4666-8666-666666666666"), execute);
    expect(result.outcome).toBe("asked");
    expect(execute).not.toHaveBeenCalled();
    expect((await events.recent(20, false))[0]?.id).toBe(result.id);
  });

  it("uses the owner gateway mount to join a recorded account, accept an opt-in and expose the launch outcome", async () => {
    const current = await pool.get("claude");
    const app = new Hono();
    const lifecycle = registerStudioLifecycleRoutes(app, {
      ownerDb: db, homePath: "/tmp/unused", runtimeOwnerId: "owner", getOwnerId: () => "owner",
      isInteractiveOwner: () => true, env: { MATRIX_FLAGS: "all" }, now: () => new Date("2026-12-08T04:00:00Z"),
    });
    try {
      const confirmed = await app.request("/api/ai/accounts/pool", {
        method: "PUT", headers: { "content-type": "application/json", accept: RUN_POLICY_MEDIA_TYPE, prefer: MID_TASK_SWITCH_PREFERENCE },
        body: JSON.stringify({ harness: current.harness, onLimit: "switch", autoContinue: false,
          members: current.members.map(({ accountRef, label, provider, kind, enabled }) => ({ accountRef, label, provider, kind, enabled })),
          baseRevision: current.revision, midTaskAutoSwitch: true }),
      });
      expect(confirmed.status).toBe(200);
      expect(await confirmed.json()).toMatchObject({ midTaskAutoSwitch: true });
      const memberId = await lifecycle.switcher.findPoolMember("claude", "max");
      expect(memberId).toBe(current.members[0]?.id);
      expect(await lifecycle.switcher.findPoolMember("codex", "max")).toBeNull();
      const execute = vi.fn(async () => true);
      const event = await lifecycle.switcher.onLimitSignal({ ...await signal("15555555-5555-4555-8555-555555555555"), memberId }, execute);
      expect(event.outcome).toBe("switched");
      expect(execute).toHaveBeenCalledOnce();
      const audit = await app.request("/api/ai/accounts/switches");
      expect(await audit.json()).toMatchObject({ events: [{ id: event.id, outcome: "switched", toMemberId: current.members[2]?.id }] });
    } finally {
      lifecycle.close();
    }
  });

  it("sends one product event per new decision, with no ids, labels or models", async () => {
    const capture = vi.fn();
    const switcher = createAccountSwitcher({ homePath: "/tmp/ws15-unused", pool: async () => pool, events: async () => events, env: { MATRIX_FLAGS: "all" }, capture });
    const input = await signal("44444444-4444-4444-8444-444444444444");
    await switcher.onLimitSignal(input);
    await switcher.onLimitSignal(input);
    expect(capture).toHaveBeenCalledTimes(1);
    const [name, props] = capture.mock.calls[0]!;
    expect(name).toBe("ai_account_limit_paused");
    expect(props).toMatchObject({ harness: "claude", outcome: "asked" });
    for (const value of Object.values(props as Record<string, unknown>)) {
      expect(["string", "number", "boolean"]).toContain(typeof value);
      expect(String(value)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}|Team seat|opus/i);
    }
  });

  it("never fails a switch when analytics throws", async () => {
    const switcher = createAccountSwitcher({ homePath: "/tmp/ws15-unused", pool: async () => pool, events: async () => events, env: { MATRIX_FLAGS: "all" },
      capture: () => { throw new Error("posthog down"); } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect((await switcher.onLimitSignal(await signal("55555555-5555-4555-8555-555555555555"))).outcome).toBe("asked");
    warn.mockRestore();
  });

  it("can offer manual resume while automatic selection for new runs is off", async () => {
    const switcher = createAccountSwitcher({ homePath: "/tmp/ws15-unused", pool: async () => pool, events: async () => events, env: { MATRIX_FLAGS: "all,-account_pool_autoswitch" } });
    const input = await signal("22222222-2222-4222-8222-222222222222");
    expect(await switcher.onLimitSignal(input)).toMatchObject({ outcome: "asked", toLabel: "Team seat" });
    expect(await switcher.selectForNewRun(input.harness, input.memberId)).toEqual({ outcome: "asked", to: null });
  });

  it("starts a named fresh run only on an explicit owner action with a current offer and a mounted executor", async () => {
    const now = () => new Date("2026-12-08T04:00:00Z");
    const switcher = createAccountSwitcher({ homePath: "/tmp/unused", pool: async () => pool, events: async () => events, env: { MATRIX_FLAGS: "all" }, now });
    const execute = vi.fn(async () => true);
    let available = false;
    let owner = "owner";
    const app = createSwitchRoutes({ events: async () => events, runtimeOwnerId: "owner", getOwnerId: () => owner, now,
      getResumeOffer: switcher.getResumeOffer, resumeExecutor: () => available ? execute : undefined, env: { MATRIX_FLAGS: "all" } });
    const input = await signal("66666666-6666-4666-8666-666666666666");
    const event = await switcher.onLimitSignal(input);
    const post = (body = {}) => app.request(`/api/ai/accounts/switches/${event.id}/resume`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    expect((await post()).status).toBe(503);
    available = true;
    owner = "other";
    expect((await post()).status).toBe(403);
    owner = "owner";
    expect((await post({ memberId: event.fromMemberId })).status).toBe(400);
    expect(execute).not.toHaveBeenCalled();
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(200);
    expect(execute).toHaveBeenCalledExactlyOnceWith({ eventId: event.id, sessionRef: input.sessionRef,
      harness: input.harness, memberId: event.toMemberId, model: input.model });
    expect(await switcher.getResumeOffer(event.id)).toBeNull();
  });

  it("is exhausted when only personal subscriptions remain", async () => {
    const current = await pool.get("claude");
    await pool.update({ harness: "claude", onLimit: "switch", autoContinue: false, baseRevision: current.revision,
      members: current.members.filter((member) => member.kind === "personal_subscription") });
    const switcher = createAccountSwitcher({ homePath: "/tmp/ws15-unused", pool: async () => pool, events: async () => events, env: { MATRIX_FLAGS: "all" } });
    expect((await switcher.onLimitSignal(await signal("33333333-3333-4333-8333-333333333333"))).outcome).toBe("exhausted");
  });

  it("undoes a historical switch once, only for the owner", async () => {
    const switcher = createAccountSwitcher({ homePath: "/tmp/ws15-unused", pool: async () => pool, events: async () => events, env: { MATRIX_FLAGS: "all" } });
    const paused = await switcher.onLimitSignal(await signal("44444444-4444-4444-8444-444444444444"));
    const event = await events.record({ ...paused, limitEventId: "77777777-7777-4777-8777-777777777777", outcome: "switched" });
    const app = (owner: string) => {
      const root = new Hono();
      root.route("/", createSwitchRoutes({ events: async () => events, runtimeOwnerId: "user_owner", getOwnerId: () => owner, env: { MATRIX_FLAGS: "all" } }));
      return root;
    };
    expect((await app("user_other").request(`/api/ai/accounts/switches/${event.id}/undo`, { method: "POST" })).status).toBe(403);
    const undone = await app("user_owner").request(`/api/ai/accounts/switches/${event.id}/undo`, { method: "POST" });
    expect(undone.status).toBe(200);
    expect((await undone.json()).undoneAt).not.toBeNull();
    expect((await app("user_owner").request(`/api/ai/accounts/switches/${event.id}/undo`, { method: "POST" })).status).toBe(404);
  });

  it("offers enabled members as spawn choices", async () => {
    const switcher = createAccountSwitcher({ homePath: "/tmp/ws15-unused", pool: async () => pool, events: async () => events, env: { MATRIX_FLAGS: "all" } });
    expect((await switcher.choices("claude")).map((choice) => choice.label)).toEqual(["Ava Max", "Ava Pro", "Team seat"]);
  });

  it.each(["validation", "execution"])("acknowledges a resume committed during %s without launching twice", async (stage) => {
    const now = () => new Date("2026-12-08T04:00:00Z");
    const switcher = createAccountSwitcher({ homePath: "/tmp/unused", pool: async () => pool, events: async () => events, env: { MATRIX_FLAGS: "all" }, now });
    const event = await switcher.onLimitSignal(await signal("88888888-8888-4888-8888-888888888888"));
    const execute = vi.fn(async () => true);
    const post = (app: ReturnType<typeof createSwitchRoutes>) => app.request(`/api/ai/accounts/switches/${event.id}/resume`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    const options = { events: async () => events, runtimeOwnerId: "owner", getOwnerId: () => "owner",
      resumeExecutor: () => execute, env: { MATRIX_FLAGS: "all" }, now };
    const first = createSwitchRoutes({ ...options, getResumeOffer: switcher.getResumeOffer });
    const unavailable = createSwitchRoutes({ ...options, getResumeOffer: async () => null });
    expect((await post(unavailable)).status).toBe(409);
    const otherCommitted = async () => {
      expect((await post(first)).status).toBe(200);
      return false;
    };
    const replay = createSwitchRoutes({ ...options, getResumeOffer: async (id) => {
      if (stage === "validation") await otherCommitted();
      return switcher.getResumeOffer(id);
    }, resumeExecutor: () => stage === "execution" ? otherCommitted : execute });
    const response = await post(replay);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ resumed: true });
    expect(execute).toHaveBeenCalledOnce();
  });
});
