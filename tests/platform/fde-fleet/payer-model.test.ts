import fc from "fast-check";
import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { bootstrapTeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { bootstrapFdeFleetDatabase, type FdeFleetDatabase } from "../../../packages/platform/src/fde-fleet/database.js";
import { APPLY_LEASE_MS, OrganizationPayers, PAYER_REQUEST_TTL_MS } from "../../../packages/platform/src/fde-fleet/payer.js";
import { TeamOrgError } from "../../../packages/platform/src/team/http.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

/**
 * Model-based test of the payer protocol (spec 2789 R-46, layer D5) against the real service:
 * random interleavings of FDE requests, customer-admin changes and decisions, billing outages,
 * approvers that die after their claim, and the 7-day lapse. The protocol's interleavings of
 * concurrent admins are checked in specs/2789-team-org-sharing/models/PayerBilling.tla.
 * Invariants on the stored rows and the billing calls:
 *  - the payer only changes after billing accepted that exact change (billing is the outside truth);
 *  - billing is told at most once per stored revision (one idempotency key per claim);
 *  - every applied change has exactly one audit row, and nothing is applied without one;
 *  - a lapsed request is never applied;
 *  - no dead request: when the view shows no pending change, a request for the other payer goes through.
 */
const home = "org_2modelhome00000000000001";
const DAY = 24 * 60 * 60_000;
let run = 0;

type Op =
  | { kind: "fdeRequest"; target: "customer" | "fde_org" }
  | { kind: "adminChange"; target: "customer" | "fde_org" }
  | { kind: "decide"; approve: boolean }
  | { kind: "billing"; up: boolean }
  | { kind: "abandon" }
  | { kind: "wait"; days: number };

const target = fc.constantFrom("customer" as const, "fde_org" as const);
const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant("fdeRequest" as const), target }),
  fc.record({ kind: fc.constant("adminChange" as const), target }),
  fc.record({ kind: fc.constant("decide" as const), approve: fc.boolean() }),
  fc.record({ kind: fc.constant("billing" as const), up: fc.boolean() }),
  fc.record({ kind: fc.constant("abandon" as const) }),
  fc.record({ kind: fc.constant("wait" as const), days: fc.constantFrom(1, 4, 8) }),
);

describe("payer: model-based test against OrganizationPayers (quality bar §9)", () => {
  let fixture: TestPlatformDb;
  let db: Kysely<FdeFleetDatabase>;

  beforeAll(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<FdeFleetDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
    await bootstrapTeamOrgDatabase(db);
    await bootstrapFdeFleetDatabase(db);
    await sql`INSERT INTO organizations (organization_id, name, slug, ai_submission, lifecycle, source_updated_at, verified_at)
      VALUES (${home}, 'finna.ai', 'modelhome', 'members', 'active', now(), now())`.execute(db);
  }, 60_000);

  afterAll(async () => {
    await destroyTestPlatformDb(fixture.db);
  });

  it("changes the payer only through billing, once per claim, always audited, never from a lapsed request", async () => {
    await fc.assert(fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 12 }), async (ops) => {
      run += 1;
      const suffix = String(run).padStart(10, "0");
      const org = `org_2pm${suffix}`;
      const admin = `user_adm${suffix}`;
      const fde = `user_fde${suffix}`;
      await sql`INSERT INTO organizations (organization_id, name, slug, ai_submission, lifecycle, source_updated_at, verified_at)
        VALUES (${org}, 'Acme', ${`acme${suffix}`}, 'members', 'active', now(), now())`.execute(db);
      await sql`INSERT INTO organization_memberships (organization_id, actor_id, membership_id, role, state, membership_epoch, source_updated_at) VALUES
        (${org}, ${admin}, ${`m1${suffix}`}, 'org:admin', 'active', 1, now()), (${org}, ${fde}, ${`m2${suffix}`}, 'org:member', 'active', 1, now())`.execute(db);
      await sql`INSERT INTO organization_fde_engagements (organization_id, fde_actor_id, home_organization_id, state) VALUES (${org}, ${fde}, ${home}, 'active')`.execute(db);

      let clock = new Date("2026-12-08T07:00:00.000Z");
      let billingUp = true;
      const accepted: Array<{ kind: string; idempotencyKey: string }> = [];
      const keys = new Set<string>();
      const payers = new OrganizationPayers({
        db,
        now: () => clock,
        billing: {
          setOrganizationPayer: async (input) => {
            expect(keys.has(input.idempotencyKey)).toBe(false); // one call per claim
            keys.add(input.idempotencyKey);
            if (!billingUp) throw new Error("billing down");
            accepted.push({ kind: input.payer.kind, idempotencyKey: input.idempotencyKey });
          },
        },
      });
      const revision = async () => (await payers.view(org, { canRequest: true, canDecide: true })).revision;
      const expected = (error: unknown) => {
        if (!(error instanceof TeamOrgError) || !["conflict", "unavailable"].includes(error.code)) throw error;
      };

      for (const op of ops) {
        if (op.kind === "billing") billingUp = op.up;
        else if (op.kind === "wait") clock = new Date(clock.getTime() + op.days * DAY);
        else if (op.kind === "abandon") {
          // An approver's process dies right after its claim: the same write as decide("approve"), and nothing after it.
          await sql`UPDATE organization_payers SET pending_state = 'applying', applying_since = ${clock}, revision = revision + 1
            WHERE organization_id = ${org} AND pending_state = 'waiting' AND pending_expires_at > ${clock}`.execute(db);
        } else if (op.kind === "fdeRequest") {
          const before = await payers.view(org, { canRequest: true, canDecide: true });
          const result = await payers.requestChange({ organizationId: org, actorId: fde, kind: op.target, revision: before.revision, actorIsCustomerAdmin: false }).catch(expected);
          // No dead request: when the view shows no pending change, a request for the other payer goes through.
          if (!before.pending && op.target !== before.payer.kind) expect(result).toBe("pending");
        } else if (op.kind === "adminChange") {
          await payers.requestChange({ organizationId: org, actorId: admin, kind: op.target, revision: await revision(), actorIsCustomerAdmin: true }).catch(expected);
        } else {
          // From the stored row: the view already hides a lapsed request, the database does not.
          const stored = await db.selectFrom("organization_payers").select(["pending_kind", "pending_expires_at"]).where("organization_id", "=", org).executeTakeFirst();
          const lapsed = Boolean(stored?.pending_kind && stored.pending_expires_at && stored.pending_expires_at.getTime() <= clock.getTime());
          const callsBefore = accepted.length;
          await payers.decide({ organizationId: org, actorId: admin, decision: op.approve ? "approve" : "deny", revision: await revision() }).catch(expected);
          if (lapsed) expect(accepted.length).toBe(callsBefore); // a lapsed request is never applied
        }

        // Invariants after every step.
        const view = await payers.view(org, { canRequest: true, canDecide: true });
        const audit = await sql<{ action: string; detail: { kind: string } }>`SELECT action, detail FROM organization_audit
          WHERE organization_id = ${org} AND action IN ('fleet.payer.approved', 'fleet.payer.changed') ORDER BY entry_id`.execute(db);
        // Every applied change was accepted by billing and audited exactly once, in order.
        expect(audit.rows.map((row) => row.detail.kind)).toEqual(accepted.map((call) => call.kind));
        // The stored payer is the last change billing accepted (or the default).
        expect(view.payer.kind).toBe(accepted.at(-1)?.kind ?? "customer");
        // A request never outlives its 7 days in the view, unless a claim on it is still inside its lease.
        if (view.pending) {
          expect(Date.parse(view.pending.expiresAt) - clock.getTime()).toBeLessThanOrEqual(PAYER_REQUEST_TTL_MS);
          const claimed = await db.selectFrom("organization_payers").select(["pending_state", "applying_since"]).where("organization_id", "=", org).executeTakeFirstOrThrow();
          const inLease = claimed.pending_state === "applying" && claimed.applying_since !== null && claimed.applying_since.getTime() >= clock.getTime() - APPLY_LEASE_MS;
          if (!inLease) expect(Date.parse(view.pending.expiresAt)).toBeGreaterThan(clock.getTime());
        }
      }
    }), {
      numRuns: 40,
      // Random runs seldom wait out the 7 days between a request and an approval, fail billing mid-approval,
      // or abandon a claim and then let it expire or take it over: pin them.
      examples: [
        [[{ kind: "fdeRequest", target: "fde_org" }, { kind: "wait", days: 8 }, { kind: "decide", approve: true }]],
        [[{ kind: "fdeRequest", target: "fde_org" }, { kind: "billing", up: false }, { kind: "decide", approve: true }, { kind: "billing", up: true }, { kind: "decide", approve: true }]],
        [[{ kind: "fdeRequest", target: "fde_org" }, { kind: "abandon" }, { kind: "wait", days: 8 }, { kind: "decide", approve: true }, { kind: "fdeRequest", target: "fde_org" }, { kind: "decide", approve: true }]],
        [[{ kind: "fdeRequest", target: "fde_org" }, { kind: "abandon" }, { kind: "wait", days: 1 }, { kind: "decide", approve: true }]],
      ],
    });
  }, 120_000);
});
