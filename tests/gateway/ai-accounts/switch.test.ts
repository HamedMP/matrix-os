import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountPoolRepository } from "../../../packages/gateway/src/ai-accounts/repository.js";
import { SwitchEventRepository, createAccountSwitcher, createSwitchRoutes } from "../../../packages/gateway/src/ai-accounts/switch-events.js";

// Spec 2792 LC-19 (E4), real SQL via PGlite. User outcome: at a limit the
// session moves to the next eligible account once, the owner can Undo, and a
// replayed signal never switches twice. Faults caught: a double switch on a
// gateway restart, a switch onto a personal subscription, a switch while the
// auto-switch flag is off, undoing an event that was not a switch.
let db: Kysely<any>;
let pool: AccountPoolRepository;
let events: SwitchEventRepository;
beforeEach(async () => {
  const pglite = await KyselyPGlite.create();
  db = new Kysely<any>({ dialect: pglite.dialect });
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
afterEach(async () => { await db.destroy(); });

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
