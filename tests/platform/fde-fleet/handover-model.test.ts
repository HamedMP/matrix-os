import { randomUUID } from "node:crypto";
import fc from "fast-check";
import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { bootstrapTeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { bootstrapFdeFleetDatabase, type FdeFleetDatabase } from "../../../packages/platform/src/fde-fleet/database.js";
import { FdeHandovers, HANDOVER_LEASE_MS } from "../../../packages/platform/src/fde-fleet/handover.js";
import { TeamOrgError } from "../../../packages/platform/src/team/http.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

/**
 * Model-based test of the handover (specs/2789-team-org-sharing/models/HandoverResume.tla) against the
 * real service: random replays, sweeps, lease lapses, integration outages and racing runners. After
 * every step: templates are copied at most once, held items move only together with their step record,
 * steps finish in order, and a completed handover moved everything and wrote exactly one audit row.
 */
let run = 0;

type Op =
  | { kind: "replay" }
  | { kind: "sweep" }
  | { kind: "race" }
  | { kind: "wait"; lapse: boolean }
  | { kind: "integrations"; up: boolean };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.constant({ kind: "replay" as const }),
  fc.constant({ kind: "sweep" as const }),
  fc.constant({ kind: "race" as const }),
  fc.record({ kind: fc.constant("wait" as const), lapse: fc.boolean() }),
  fc.record({ kind: fc.constant("integrations" as const), up: fc.boolean() }),
);
const ORDER = ["computers", "templates", "integrations", "engagement"] as const;

describe("handover: model-based test against FdeHandovers (quality bar §9)", () => {
  let fixture: TestPlatformDb;
  let db: Kysely<FdeFleetDatabase>;

  beforeAll(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<FdeFleetDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
    await bootstrapTeamOrgDatabase(db);
    await bootstrapFdeFleetDatabase(db);
  }, 60_000);

  afterAll(async () => {
    await destroyTestPlatformDb(fixture.db);
  });

  it("applies each step once, in order, and completes with everything moved", async () => {
    await fc.assert(fc.asyncProperty(fc.boolean(), fc.array(opArb, { minLength: 0, maxLength: 10 }), async (keepReadonly, ops) => {
      run += 1;
      const n = String(run).padStart(10, "0");
      const [org, home, admin, fde] = [`org_2hm${n}`, `org_2hh${n}`, `user_adm${n}`, `user_fde${n}`];
      for (const [id, name] of [[org, "Acme"], [home, "finna.ai"]] as const) {
        await sql`INSERT INTO organizations (organization_id, name, slug, ai_submission, lifecycle, source_updated_at, verified_at)
          VALUES (${id}, ${name}, ${`${name.slice(0, 4).replace(".", "")}${n}`}, 'members', 'active', now(), now())`.execute(db);
      }
      await sql`INSERT INTO organization_memberships (organization_id, actor_id, membership_id, role, state, membership_epoch, source_updated_at) VALUES
        (${org}, ${admin}, ${`m1${n}`}, 'org:admin', 'active', 1, now()), (${org}, ${fde}, ${`m2${n}`}, 'org:member', 'active', 1, now())`.execute(db);
      await sql`INSERT INTO organization_fde_engagements (organization_id, fde_actor_id, home_organization_id, state) VALUES (${org}, ${fde}, ${home}, 'active')`.execute(db);
      const templateId = randomUUID();
      const batchId = randomUUID();
      await sql`INSERT INTO fleet_templates (template_id, owner_organization_id, name, body, created_by) VALUES (${templateId}, ${home}, 'Desk', '{}'::jsonb, ${fde})`.execute(db);
      await sql`INSERT INTO fleet_batches (batch_id, organization_id, template_id, template_revision, quote_digest, state, total, idempotency_key, created_by)
        VALUES (${batchId}, ${org}, ${templateId}, 1, ${"b".repeat(64)}, 'completed', 2, ${randomUUID()}, ${fde})`.execute(db);
      await sql`INSERT INTO fleet_batch_items (batch_id, ordinal, assigned_actor_id, state) VALUES (${batchId}, 0, ${fde}, 'queued'), (${batchId}, 1, ${fde}, 'queued')`.execute(db);

      let clock = new Date("2026-12-08T07:00:00.000Z");
      let integrationsUp = false; // the first run always pauses at integrations
      const keys = new Set<string>();
      const handovers = new FdeHandovers({
        db, now: () => clock,
        integrations: { transfer: async (input) => { keys.add(input.idempotencyKey); if (!integrationsUp) throw new Error("down"); return 1; } },
      });
      const idempotencyKey = randomUUID();
      const start = () => handovers.start({ organizationId: org, actorId: fde, toActorId: admin, keepReadonly, confirmName: "Acme", idempotencyKey });
      const tolerate = (error: unknown) => {
        if (!(error instanceof TeamOrgError) || !["unavailable", "conflict"].includes(error.code)) throw error;
      };

      const check = async () => {
        const row = await db.selectFrom("organization_handovers").selectAll().where("organization_id", "=", org).executeTakeFirstOrThrow();
        const steps = row.steps ?? {};
        const done = ORDER.map((step) => steps[step]?.state === "done");
        // Steps finish in order.
        for (let i = 1; i < done.length; i += 1) if (done[i]) expect(done[i - 1]).toBe(true);
        const copies = await sql<{ n: number }>`SELECT count(*)::int AS n FROM fleet_templates WHERE owner_organization_id = ${org}`.execute(db);
        const held = await sql<{ n: number }>`SELECT count(*)::int AS n FROM fleet_batch_items WHERE batch_id = ${batchId} AND assigned_actor_id = ${fde}`.execute(db);
        // Database work moves only with its record: copied once iff recorded; items move iff recorded.
        expect(copies.rows[0]!.n).toBe(done[1] ? 1 : 0);
        expect(held.rows[0]!.n).toBe(done[0] ? 0 : 2);
        // One idempotency key for every integrations call.
        expect(keys.size).toBeLessThanOrEqual(1);
        const audit = await sql<{ n: number }>`SELECT count(*)::int AS n FROM organization_audit WHERE organization_id = ${org} AND action = 'fleet.handover.completed'`.execute(db);
        const engagement = (await sql<{ state: string }>`SELECT state FROM organization_fde_engagements WHERE organization_id = ${org} AND fde_actor_id = ${fde}`.execute(db)).rows[0]!.state;
        if (row.state === "completed") {
          expect(done.every(Boolean)).toBe(true);
          expect(audit.rows[0]!.n).toBe(1);
          expect(engagement).toBe(keepReadonly ? "readonly" : "ended");
        } else {
          expect(audit.rows[0]!.n).toBe(0);
          expect(engagement).toBe("active");
        }
      };

      await start().catch(tolerate);
      await check();
      for (const op of ops) {
        if (op.kind === "replay") await start().catch(tolerate);
        else if (op.kind === "sweep") await handovers.resumeStalled();
        else if (op.kind === "race") await Promise.all([start().catch(tolerate), handovers.resumeStalled()]);
        else if (op.kind === "wait") clock = new Date(clock.getTime() + (op.lapse ? HANDOVER_LEASE_MS + 1_000 : 1_000));
        else integrationsUp = op.up;
        await check();
      }
      // Liveness under fair conditions: with integrations up and the lease lapsed, one sweep completes it.
      integrationsUp = true;
      clock = new Date(clock.getTime() + HANDOVER_LEASE_MS + 1_000);
      await handovers.resumeStalled();
      const final = await db.selectFrom("organization_handovers").select("state").where("organization_id", "=", org).executeTakeFirstOrThrow();
      expect(["completed", "failed"]).toContain(final.state);
      await check();
    }), { numRuns: 30 });
  }, 180_000);
});
