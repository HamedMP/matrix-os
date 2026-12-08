/**
 * Spec 2795 B6 (R-S11, Figma 42.4) on Postgres. Outcomes: each routed request reserves a ceiling and is
 * attributed to its requester; at the cap the request is refused with one notice and nothing runs; a
 * duplicate settle changes nothing; a leaked reservation is released after 24 h; members see only their
 * own row and admins set caps (revision-checked); an empty month is empty, never "$0 under cap".
 */
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
    // Under the cap: admitted (19.50 < 20), which reserves past it; the next one is refused.
    expect((await spend.reserve(key("Ev2"))).status).toBe("reserved");
    expect((await spend.reserve(key("Ev3"))).status).toBe("at_cap");
    // A redelivered event keeps its first outcome.
    expect((await spend.reserve(key("Ev3"))).status).toBe("at_cap");
    expect((await spend.reserve(key("Ev2"))).status).toBe("reserved");
    const page = await spend.list("org_1", "2026-12", undefined);
    expect(page.rows).toEqual([expect.objectContaining({ actorId: "user_theo", requests: 2, spendMicrousd: 19_500_000, reservedMicrousd: 2_000_000, capMicrousd: 20_000_000 })]);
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
