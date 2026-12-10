/**
 * Spec 2795 B6 (R-S11, Figma 42.4) on Postgres. Outcomes: each routed request reserves a ceiling and is
 * attributed to its requester; at the cap the request is refused with one notice and nothing runs; a
 * duplicate settle changes nothing; a leaked reservation is released after 24 h; members see only their
 * own row and admins set caps (revision-checked); an empty month is empty, never "$0 under cap".
 */
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRealCollaborationTestDatabase } from "../gateway/collaboration-test-support.js";
import { migrateMessagingV2 } from "../../packages/platform/src/database/migrations/messaging-v2.js";
import { SlackSpendRepository, spendMonths, type SlackSpendDatabase } from "../../packages/platform/src/slack/spend.js";
import { slackSpendLine, SLACK_SPEND_LINE } from "@matrix-os/contracts";

let db: Kysely<SlackSpendDatabase>;
let clock: Date;
let spend: SlackSpendRepository;
const key = (eventId: string) => ({ appId: "A1", teamId: "T1", eventId, orgId: "org_1", actorId: "user_theo" });

beforeEach(async () => {
  clock = new Date("2026-12-08T03:00:00Z");
  const instance = await KyselyPGlite.create();
  db = new Kysely<SlackSpendDatabase>({ dialect: instance.dialect });
  await migrateMessagingV2(db as never);
  spend = new SlackSpendRepository(db, { now: () => clock });
});
afterEach(async () => { await db.destroy(); });

describe("Slack spend per requester (R-S11)", () => {
  it("reserves the $2 ceiling, settles the real cost once, and refuses at the cap", async () => {
    expect(await spend.reserve(key("Ev1"))).toEqual({ status: "reserved", capMicrousd: 20_000_000 });
    expect(await spend.settle(key("Ev1"), 19_500_000)).toEqual({ status: "settled", microusd: 19_500_000, capMicrousd: 20_000_000 });
    // Duplicate settle: no double count.
    expect(await spend.settle(key("Ev1"), 19_500_000)).toMatchObject({ status: "settled", microusd: 19_500_000 });
    // $19.50 spent: another $2 ceiling would pass the $20 cap, so it is refused.
    expect((await spend.reserve(key("Ev3"))).status).toBe("at_cap");
    // A redelivered event keeps its first outcome.
    expect((await spend.reserve(key("Ev3"))).status).toBe("at_cap");
    expect((await spend.reserve(key("Ev1"))).status).toBe("reserved");
    const page = await spend.list("org_1", "2026-12", undefined);
    expect(page.rows).toEqual([expect.objectContaining({ actorId: "user_theo", requests: 1, spendMicrousd: 19_500_000, reservedMicrousd: 0, capMicrousd: 20_000_000 })]);
  });

  it("refuses a reservation that would pass the cap: $19 spent, $20 cap, $2 ceiling (codex P1-2)", async () => {
    await spend.reserve(key("Ev1"));
    await spend.settle(key("Ev1"), 19_000_000);
    expect(await spend.reserve(key("Ev2"))).toEqual({ status: "at_cap", capMicrousd: 20_000_000 });
    expect((await spend.list("org_1", "2026-12", undefined)).rows[0]).toMatchObject({ requests: 1, spendMicrousd: 19_000_000, reservedMicrousd: 0 });
    // Exactly reaching the cap is allowed: $18 spent + $2 ceiling = $20.
    await spend.setCap("org_1", "user_mia", { capMicrousd: 2_000_000, baseRevision: 0 }, "user_admin");
    expect((await spend.reserve({ ...key("Ev4"), actorId: "user_mia" })).status).toBe("reserved");
    expect((await spend.reserve({ ...key("Ev5"), actorId: "user_mia" })).status).toBe("at_cap");
  });

  it("honours a cap an admin lowers while the request is being admitted (codex P1-2)", async () => {
    // The admin write lands after admission starts and before its transaction: the reservation must see it.
    let lowered: Promise<unknown> | undefined;
    const racing = new SlackSpendRepository(db, { now: () => {
      lowered ??= spend.setCap("org_1", "user_theo", { capMicrousd: 1_000_000, baseRevision: 0 }, "user_admin");
      return clock;
    } });
    expect(await racing.reserve(key("Ev1"))).toEqual({ status: "at_cap", capMicrousd: 1_000_000 });
    expect(await lowered).toBe("ok");
    // The org policy is read in the same transaction too.
    await spend.setCap("org_1", "user_theo", { capMicrousd: null, baseRevision: 1 }, "user_admin");
    let policy: Promise<unknown> | undefined;
    const racingPolicy = new SlackSpendRepository(db, { now: () => {
      policy ??= spend.updatePolicy("org_1", { defaultCapMicrousd: 1_500_000, baseRevision: 0 }, "user_admin");
      return clock;
    } });
    expect(await racingPolicy.reserve(key("Ev2"))).toEqual({ status: "at_cap", capMicrousd: 1_500_000 });
    expect(await policy).toBe("ok");
  });

  it("keeps an unknown-cost reservation against the cap until the 24 h sweep (codex P1-1 fail closed)", async () => {
    await spend.setCap("org_1", "user_theo", { capMicrousd: 2_000_000, baseRevision: 0 }, "user_admin");
    expect((await spend.reserve(key("Ev1"))).status).toBe("reserved");
    // The run finished but no cost was captured: it never settles as $0 and still blocks the next request.
    expect(await spend.settle(key("Ev1"), null)).toEqual({ status: "settled", microusd: null, capMicrousd: 2_000_000 });
    expect((await spend.reserve(key("Ev2"))).status).toBe("at_cap");
    clock = new Date(clock.getTime() + 24 * 3_600_000 + 1);
    await spend.sweep();
    expect((await spend.list("org_1", "2026-12", undefined)).rows[0]).toMatchObject({ reservedMicrousd: 0, spendMicrousd: 0 });
    expect((await spend.reserve(key("Ev3"))).status).toBe("reserved");
  });

  it("keeps an unknown-cost request counted against the cap instead of settling it at $0", async () => {
    await spend.reserve(key("Ev1"));
    expect(await spend.settle(key("Ev1"), null)).toEqual({ status: "settled", microusd: null, capMicrousd: 20_000_000 });
    expect((await spend.list("org_1", "2026-12", undefined)).rows[0]).toMatchObject({ reservedMicrousd: 2_000_000, spendMicrousd: 0 });
    // The real cost can still settle it later.
    expect(await spend.settle(key("Ev1"), 40_000)).toMatchObject({ microusd: 40_000 });
    expect((await spend.list("org_1", "2026-12", undefined)).rows[0]).toMatchObject({ reservedMicrousd: 0, spendMicrousd: 40_000 });
  });

  it("releases a leaked reservation after 24 hours", async () => {
    await spend.reserve(key("Ev1"));
    clock = new Date(clock.getTime() + 24 * 3_600_000 + 1);
    await spend.sweep();
    expect((await spend.list("org_1", "2026-12", undefined)).rows[0]).toMatchObject({ reservedMicrousd: 0, spendMicrousd: 0 });
    expect(await spend.settle(key("Ev1"), 100)).toMatchObject({ status: "settled", microusd: null });
  });

  it("keeps the cap's revision when it returns to the default, so a stale page still conflicts (Greptile #4149)", async () => {
    expect(await spend.setCap("org_1", "user_theo", { capMicrousd: 5_000_000, baseRevision: 0 }, "user_admin")).toBe("ok");
    expect(await spend.setCap("org_1", "user_theo", { capMicrousd: null, baseRevision: 1 }, "user_admin")).toBe("ok");
    expect(await spend.capFor("org_1", "user_theo")).toBe(20_000_000);
    expect(await spend.setCap("org_1", "user_theo", { capMicrousd: 8_000_000, baseRevision: 2 }, "user_admin")).toBe("ok");
    // A page still holding revision 1 (or 0) cannot overwrite the newer cap.
    expect(await spend.setCap("org_1", "user_theo", { capMicrousd: null, baseRevision: 1 }, "user_admin")).toBe("conflict");
    expect(await spend.setCap("org_1", "user_theo", { capMicrousd: 1_000_000, baseRevision: 0 }, "user_admin")).toBe("conflict");
    expect(await spend.capFor("org_1", "user_theo")).toBe(8_000_000);
  });

  it("keeps a per-person cap with revisions and falls back to the org default", async () => {
    expect(await spend.setCap("org_1", "user_theo", { capMicrousd: 5_000_000, baseRevision: 0 }, "user_admin")).toBe("ok");
    expect(await spend.setCap("org_1", "user_theo", { capMicrousd: 6_000_000, baseRevision: 0 }, "user_admin")).toBe("conflict");
    expect(await spend.capFor("org_1", "user_theo")).toBe(5_000_000);
    expect(await spend.setCap("org_1", "user_theo", { capMicrousd: null, baseRevision: 1 }, "user_admin")).toBe("ok");
    expect(await spend.updatePolicy("org_1", { defaultCapMicrousd: 50_000_000, baseRevision: 0 }, "user_admin")).toBe("ok");
    expect(await spend.capFor("org_1", "user_theo")).toBe(50_000_000);
  });

  it("returns an empty month as empty and offers the current month plus 12", async () => {
    expect((await spend.list("org_1", "2026-11", undefined)).rows).toEqual([]);
    const months = spendMonths(clock);
    expect(months).toHaveLength(13);
    expect(months[0]).toBe("2026-12");
    expect(months[12]).toBe("2025-12");
  });

  it("writes the spend line from the settled amount, or billing… until known", () => {
    expect(slackSpendLine(40_000, 20_000_000)).toBe("$0.04 · billed to you · cap $20/month");
    expect(slackSpendLine(null, 20_000_000)).toBe("billing… · billed to you · cap $20/month");
    expect(SLACK_SPEND_LINE.test(slackSpendLine(40_000, 20_000_000))).toBe(true);
  });
});

// Codex P1-2 on real PostgreSQL (independent pool connections).
describe.skipIf(!process.env.MATRIX_TEST_POSTGRES_URL)("Slack spend races on PostgreSQL", () => {
  let real: Kysely<SlackSpendDatabase>;
  let destroy: () => Promise<void>;
  beforeEach(async () => {
    const fixture = await createRealCollaborationTestDatabase();
    real = fixture.db as unknown as Kysely<SlackSpendDatabase>; destroy = fixture.destroy;
    await migrateMessagingV2(real as never);
  });
  afterEach(async () => { await destroy(); });

  it("admits exactly as many racing requests as still fit under the cap", async () => {
    const repo = new SlackSpendRepository(real);
    await repo.reserve(key("EvSeed"));
    await repo.settle(key("EvSeed"), 15_000_000);
    // $15 spent, $20 cap, $2 ceiling: two more fit ($19), the rest would pass the cap.
    const outcomes = await Promise.all(Array.from({ length: 8 }, (_, i) => repo.reserve(key(`EvRace${i}`))));
    expect(outcomes.filter((outcome) => outcome.status === "reserved")).toHaveLength(2);
    const row = await real.selectFrom("slack_requester_spend").select(["spend_microusd", "reserved_microusd"]).executeTakeFirstOrThrow();
    expect(Number(row.spend_microusd) + Number(row.reserved_microusd)).toBe(19_000_000);
  });

  it("never admits past a cap an admin lowers at the same moment", async () => {
    const repo = new SlackSpendRepository(real);
    for (let round = 0; round < 10; round++) {
      const actorId = `user_${round}`;
      const [outcome, written] = await Promise.all([repo.reserve({ ...key(`EvCap${round}`), actorId }),
        repo.setCap("org_1", actorId, { capMicrousd: 1_000_000, baseRevision: 0 }, "user_admin")]);
      expect(written).toBe("ok");
      // Either the reservation committed under the old cap, or it saw the lowered cap and was refused.
      if (outcome.status === "reserved") expect(outcome.capMicrousd).toBe(20_000_000);
      else expect(outcome.capMicrousd).toBe(1_000_000);
      // Once the lowered cap is committed, nothing more is admitted.
      expect(await repo.reserve({ ...key(`EvAfter${round}`), actorId })).toEqual({ status: "at_cap", capMicrousd: 1_000_000 });
    }
  });
});
