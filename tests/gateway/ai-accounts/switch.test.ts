import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
    expect(first).toMatchObject({ outcome: "switched", toLabel: "Team seat", model: "claude-opus-5" });
    const replay = await switcher.onLimitSignal(input);
    expect(replay.id).toBe(first.id);
    expect(await events.recent()).toHaveLength(1);
  });

  it("asks instead of switching while account_pool_autoswitch is off", async () => {
    const switcher = createAccountSwitcher({ homePath: "/tmp/ws15-unused", pool: async () => pool, events: async () => events, env: { MATRIX_FLAGS: "all,-account_pool_autoswitch" } });
    expect(await switcher.onLimitSignal(await signal("22222222-2222-4222-8222-222222222222"))).toMatchObject({ outcome: "asked", toMemberId: null });
  });

  it("is exhausted when only personal subscriptions remain", async () => {
    const current = await pool.get("claude");
    await pool.update({ harness: "claude", onLimit: "switch", autoContinue: false, baseRevision: current.revision,
      members: current.members.filter((member) => member.kind === "personal_subscription") });
    const switcher = createAccountSwitcher({ homePath: "/tmp/ws15-unused", pool: async () => pool, events: async () => events, env: { MATRIX_FLAGS: "all" } });
    expect((await switcher.onLimitSignal(await signal("33333333-3333-4333-8333-333333333333"))).outcome).toBe("exhausted");
  });

  it("undoes a switch once, only for the owner", async () => {
    const switcher = createAccountSwitcher({ homePath: "/tmp/ws15-unused", pool: async () => pool, events: async () => events, env: { MATRIX_FLAGS: "all" } });
    const event = await switcher.onLimitSignal(await signal("44444444-4444-4444-8444-444444444444"));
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
});
