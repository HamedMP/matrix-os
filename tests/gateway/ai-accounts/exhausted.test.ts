import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountPoolRepository } from "../../../packages/gateway/src/ai-accounts/repository.js";
import { SwitchEventRepository, createAccountSwitcher } from "../../../packages/gateway/src/ai-accounts/switch-events.js";
import { ExhaustedPromptRepository, createExhaustedRoutes, sweepDueResets } from "../../../packages/gateway/src/ai-accounts/exhausted.js";

// Spec 2792 LC-19 / E5 (Figma 5.6b), real SQL via PGlite. User outcome: when
// every account is out, the owner is asked once per session how to go on,
// and "wait" resumes the session at the reset. Faults caught: the dialog
// asked twice for one session, a second answer overwriting the first, Matrix
// AI credit offered without a balance, a resume before the reset or twice,
// a lost wait when the session port is not there yet.
let db: Kysely<any>;
let pool: AccountPoolRepository;
let events: SwitchEventRepository;
let prompts: ExhaustedPromptRepository;
beforeEach(async () => {
  const pglite = await KyselyPGlite.create();
  db = new Kysely<any>({ dialect: pglite.dialect });
  pool = new AccountPoolRepository(db);
  events = new SwitchEventRepository(db);
  prompts = new ExhaustedPromptRepository(db);
  await pool.bootstrap();
  await events.bootstrap();
  await prompts.bootstrap();
  await pool.update({
    harness: "claude", onLimit: "switch", autoContinue: false, baseRevision: 0,
    members: [{ accountRef: "max", label: "Ava Max", provider: "anthropic", kind: "personal_subscription", enabled: true }],
  });
});
afterEach(async () => { await db.destroy(); });

const RESET = "2026-12-08T08:00:00.000Z";
const signal = async (limitEventId: string, sessionRef = "session/abc") => ({
  sessionRef, harness: "claude" as const, memberId: (await pool.get("claude")).members[0]!.id,
  limitEventId, window: "5h" as const, resetsAt: RESET, model: "claude-opus-5", observedAt: "2026-12-08T03:00:00.000Z",
});

function switcher() {
  return createAccountSwitcher({ homePath: "/tmp/ws15-unused", pool: async () => pool, events: async () => events, prompts: async () => prompts, env: { MATRIX_FLAGS: "all" } });
}

function routes(credit: number | null = null) {
  const app = new Hono();
  app.route("/", createExhaustedRoutes({
    prompts: async () => prompts, runtimeOwnerId: "owner", getOwnerId: () => "owner", env: { MATRIX_FLAGS: "all" },
    creditBalanceUsd: async () => credit, now: () => new Date("2026-12-08T03:05:00.000Z"),
  }));
  return app;
}

describe("no accounts left (5.6b)", () => {
  it("asks once per session, even across later limits", async () => {
    const s = switcher();
    expect((await s.onLimitSignal(await signal("11111111-1111-4111-8111-111111111111"))).outcome).toBe("exhausted");
    await s.onLimitSignal(await signal("22222222-2222-4222-8222-222222222222"));
    const res = await routes().request("/api/ai/accounts/exhausted");
    const body = await res.json();
    expect(body.prompts).toHaveLength(1);
    expect(body.prompts[0]).toMatchObject({ sessionRef: "session/abc", resetsAt: RESET, choice: null, options: ["wait", "handoff", "keep_paused"] });
  });

  it("offers Matrix AI credit only with a balance", async () => {
    await switcher().onLimitSignal(await signal("33333333-3333-4333-8333-333333333333"));
    const body = await (await routes(4.5).request("/api/ai/accounts/exhausted")).json();
    expect(body.prompts[0].options).toEqual(["wait", "handoff", "credit", "keep_paused"]);
  });

  it("takes the first answer only and refuses an option that is not on offer", async () => {
    await switcher().onLimitSignal(await signal("44444444-4444-4444-8444-444444444444"));
    const [prompt] = (await (await routes().request("/api/ai/accounts/exhausted")).json()).prompts;
    const choose = (choice: string, app = routes()) => app.request(`/api/ai/accounts/exhausted/${prompt.eventId}/choice`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ choice }),
    });
    expect((await choose("credit")).status).toBe(409);
    expect((await choose("wait")).status).toBe(200);
    expect((await choose("handoff")).status).toBe(409);
    expect((await (await routes().request("/api/ai/accounts/exhausted")).json()).prompts).toHaveLength(0);
  });

  it("logs malformed choice JSON and leaves the owner's prompt unanswered", async () => {
    await switcher().onLimitSignal(await signal("66666666-6666-4666-8666-666666666666"));
    const [prompt] = await prompts.pending();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const res = await routes().request(`/api/ai/accounts/exhausted/${prompt!.eventId}/choice`, {
        method: "POST", headers: { "content-type": "application/json" }, body: "{",
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
      expect(await prompts.pending()).toEqual([prompt]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("[ai-accounts]"), "SyntaxError");
    } finally {
      warn.mockRestore();
    }
  });

  it("resumes a waiting session once, after the reset, and keeps waiting while WS-4 is not there", async () => {
    await switcher().onLimitSignal(await signal("55555555-5555-4555-8555-555555555555"));
    const [prompt] = await prompts.pending();
    await prompts.choose(prompt!.eventId, "wait", new Date("2026-12-08T03:06:00.000Z"));
    const resume = vi.fn(async () => true);
    expect(await sweepDueResets({ prompts, control: () => ({ continueSession: resume }), now: new Date("2026-12-08T07:59:00.000Z") })).toBe(0);
    expect(await sweepDueResets({ prompts, control: () => null, now: new Date("2026-12-08T08:01:00.000Z") })).toBe(0);
    expect(await sweepDueResets({ prompts, control: () => ({ continueSession: resume }), now: new Date("2026-12-08T08:01:00.000Z") })).toBe(1);
    expect(resume).toHaveBeenCalledWith("session/abc", "account_reset");
    expect(await sweepDueResets({ prompts, control: () => ({ continueSession: resume }), now: new Date("2026-12-08T08:02:00.000Z") })).toBe(0);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("answers 503 while the lifecycle flag is off and 403 for another owner", async () => {
    const off = new Hono();
    off.route("/", createExhaustedRoutes({ prompts: async () => prompts, runtimeOwnerId: "owner", getOwnerId: () => "owner", env: { MATRIX_FLAGS: "studio_v2" } }));
    expect((await off.request("/api/ai/accounts/exhausted")).status).toBe(503);
    const other = new Hono();
    other.route("/", createExhaustedRoutes({ prompts: async () => prompts, runtimeOwnerId: "owner", getOwnerId: () => "intruder", env: { MATRIX_FLAGS: "all" } }));
    expect((await other.request("/api/ai/accounts/exhausted")).status).toBe(403);
  });
});
