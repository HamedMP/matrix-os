/**
 * Per-customer payer (spec 2789 R-46, layer D5). "Customer pays" or "<FDE org> pays and re-bills".
 * An FDE's change waits up to 7 days for a customer admin who is not an FDE on the org; a customer
 * admin's own change applies at once. An org with no customer admin refuses the request.
 *
 * No lock is held across the billing call (§11): a decision claims the request with a
 * revision-checked UPDATE (one winner), calls billing outside any transaction, then applies the
 * change or puts the request back. A claim left by a crash is reclaimable after APPLY_LEASE_MS, and
 * once the request's 7 days have also passed a new request replaces it. A holder that comes back
 * after its claim was taken loses the revision check, applies nothing and answers "Changed elsewhere".
 * The protocol is model-checked in specs/2789-team-org-sharing/models/PayerBilling.tla.
 */
import type { OrganizationPayer, OrganizationPayerKind } from "@matrix-os/contracts";
import { sql, type Kysely } from "kysely";
import { recordOrgAudit } from "../team/audit.js";
import type { TeamOrgDatabase } from "../team/database.js";
import { TeamOrgError } from "../team/http.js";
import type { FdeFleetDatabase, OrganizationPayersTable } from "./database.js";

export const PAYER_REQUEST_TTL_MS = 7 * 24 * 60 * 60_000;
export const APPLY_LEASE_MS = 5 * 60_000;

/** WS-15 `billing.setOrganizationPayer` (spec Q7). Must be idempotent per `idempotencyKey`. */
export interface OrganizationPayerBilling {
  setOrganizationPayer(input: {
    organizationId: string;
    payer: { kind: OrganizationPayerKind; payerOrganizationId?: string };
    idempotencyKey: string;
  }): Promise<void>;
}

type Target = { kind: OrganizationPayerKind; payerOrganizationId: string | null };
type Row = Pick<OrganizationPayersTable, "payer_kind" | "payer_organization_id" | "pending_kind" | "pending_payer_organization_id" | "pending_requested_by" | "pending_state"> & {
  pending_expires_at: Date | null;
  applying_since: Date | null;
  revision: number;
};

export class OrganizationPayers {
  private readonly now: () => Date;

  constructor(private readonly deps: {
    db: Kysely<FdeFleetDatabase>;
    billing?: OrganizationPayerBilling;
    resolveNames?(actorIds: readonly string[]): Promise<Map<string, string>>;
    now?: () => Date;
  }) {
    this.now = deps.now ?? (() => new Date());
  }

  get billingAvailable(): boolean {
    return Boolean(this.deps.billing);
  }

  async view(organizationId: string, rights: { canRequest: boolean; canDecide: boolean }): Promise<OrganizationPayer> {
    const row = await this.row(organizationId);
    const pending = this.livePending(row);
    const orgIds = [organizationId, row.payer_organization_id, pending?.payerOrganizationId].filter((id): id is string => Boolean(id));
    const [orgNames, requester] = await Promise.all([
      this.orgNames(orgIds),
      pending && row.pending_requested_by && this.deps.resolveNames
        ? this.deps.resolveNames([row.pending_requested_by]).then((names) => names.get(row.pending_requested_by!))
        : Promise.resolve(undefined),
    ]);
    const label = (target: Target) => target.kind === "fde_org"
      ? `${orgNames.get(target.payerOrganizationId ?? "") ?? "Your FDE organization"} pays and re-bills`
      : `${orgNames.get(organizationId) ?? "The customer"} pays`;
    const current: Target = { kind: row.payer_kind, payerOrganizationId: row.payer_organization_id };
    return {
      organizationId,
      payer: { kind: current.kind, ...(current.payerOrganizationId ? { payerOrganizationId: current.payerOrganizationId } : {}), label: label(current) },
      pending: pending ? {
        kind: pending.kind,
        ...(pending.payerOrganizationId ? { payerOrganizationId: pending.payerOrganizationId } : {}),
        label: label(pending),
        ...(requester ? { requestedByName: requester.slice(0, 200) } : {}),
        expiresAt: pending.expiresAt.toISOString(),
      } : null,
      canRequest: rights.canRequest,
      canDecide: rights.canDecide && this.billingAvailable,
      billingAvailable: this.billingAvailable,
      revision: row.revision,
    };
  }

  /**
   * An FDE's change waits for a customer admin ("pending"); a customer admin's own change applies now
   * ("applied"). Refused when the org has no customer admin, or a live request is already waiting.
   */
  async requestChange(input: { organizationId: string; actorId: string; kind: OrganizationPayerKind; revision: number; actorIsCustomerAdmin: boolean }): Promise<"pending" | "applied"> {
    if (input.actorIsCustomerAdmin && !this.deps.billing) throw new TeamOrgError("unavailable", "Billing changes aren't available yet");
    const now = this.now();
    const claimed = await this.deps.db.transaction().execute(async (trx) => {
      if (!(await hasCustomerAdmin(trx, input.organizationId))) throw new TeamOrgError("conflict", "Invite a customer admin first");
      const target = await this.resolveTarget(trx, input);
      await trx.insertInto("organization_payers").values({ organization_id: input.organizationId, payer_kind: "customer" })
        .onConflict((conflict) => conflict.column("organization_id").doNothing()).execute();
      const updated = await trx.updateTable("organization_payers")
        .set({
          pending_kind: target.kind,
          pending_payer_organization_id: target.payerOrganizationId,
          pending_requested_by: input.actorId,
          pending_expires_at: new Date(now.getTime() + PAYER_REQUEST_TTL_MS),
          pending_state: input.actorIsCustomerAdmin ? "applying" : "waiting",
          applying_since: input.actorIsCustomerAdmin ? now : null,
          revision: sql`revision + 1`,
        })
        .where("organization_id", "=", input.organizationId)
        .where("revision", "=", input.revision)
        // Replaces nothing, or a request past its 7 days that is waiting or whose claim was abandoned.
        .where((eb) => eb.or([
          eb("pending_kind", "is", null),
          eb.and([eb("pending_expires_at", "<=", now), eb.or([
            eb("pending_state", "=", "waiting"),
            eb.and([eb("pending_state", "=", "applying"), eb("applying_since", "<", new Date(now.getTime() - APPLY_LEASE_MS))]),
          ])]),
        ]))
        .where((eb) => eb.or([eb("payer_kind", "!=", target.kind), eb("payer_organization_id", "is distinct from", target.payerOrganizationId)]))
        .returning(["revision"])
        .executeTakeFirst();
      if (!updated) {
        const current = await trx.selectFrom("organization_payers").select(["payer_kind", "payer_organization_id"])
          .where("organization_id", "=", input.organizationId).executeTakeFirst();
        const same = current?.payer_kind === target.kind && (current.payer_organization_id ?? null) === target.payerOrganizationId;
        throw new TeamOrgError("conflict", same ? "Already the payer" : "Changed elsewhere");
      }
      if (!input.actorIsCustomerAdmin) {
        await audit(trx, input.organizationId, input.actorId, "fleet.payer.requested", target);
      }
      return { revision: Number(updated.revision), target };
    });
    if (!input.actorIsCustomerAdmin) return "pending";
    await this.applyClaim({ organizationId: input.organizationId, actorId: input.actorId, claim: claimed, action: "fleet.payer.changed", onFailure: "clear" });
    return "applied";
  }

  async decide(input: { organizationId: string; actorId: string; decision: "approve" | "deny"; revision: number }): Promise<void> {
    const now = this.now();
    if (input.decision === "deny") {
      const denied = await this.deps.db.transaction().execute(async (trx) => {
        const row = await trx.updateTable("organization_payers")
          .set({ ...CLEARED_PENDING, revision: sql`revision + 1` })
          .where("organization_id", "=", input.organizationId).where("revision", "=", input.revision)
          .where("pending_state", "=", "waiting").where("pending_expires_at", ">", now)
          .returning(["pending_kind"]).executeTakeFirst();
        if (row) await recordOrgAudit(trx as unknown as Kysely<TeamOrgDatabase>, { organizationId: input.organizationId, actorId: input.actorId, action: "fleet.payer.denied", subjectRef: input.organizationId });
        return row;
      });
      if (!denied) throw new TeamOrgError("conflict", "Changed elsewhere");
      return;
    }
    if (!this.deps.billing) throw new TeamOrgError("unavailable", "Billing changes aren't available yet");
    const claimed = await this.deps.db.updateTable("organization_payers")
      .set({ pending_state: "applying", applying_since: now, revision: sql`revision + 1` })
      .where("organization_id", "=", input.organizationId).where("revision", "=", input.revision)
      .where("pending_expires_at", ">", now)
      .where((eb) => eb.or([
        eb("pending_state", "=", "waiting"),
        eb.and([eb("pending_state", "=", "applying"), eb("applying_since", "<", new Date(now.getTime() - APPLY_LEASE_MS))]),
      ]))
      .returning(["revision", "pending_kind", "pending_payer_organization_id"])
      .executeTakeFirst();
    if (!claimed?.pending_kind) throw new TeamOrgError("conflict", "Changed elsewhere");
    await this.applyClaim({
      organizationId: input.organizationId,
      actorId: input.actorId,
      claim: { revision: Number(claimed.revision), target: { kind: claimed.pending_kind, payerOrganizationId: claimed.pending_payer_organization_id } },
      action: "fleet.payer.approved",
      onFailure: "release",
    });
  }

  /** Billing first (outside any transaction), then the change and its audit row together. */
  private async applyClaim(input: {
    organizationId: string;
    actorId: string;
    claim: { revision: number; target: Target };
    action: "fleet.payer.approved" | "fleet.payer.changed";
    onFailure: "release" | "clear";
  }): Promise<void> {
    const { target, revision } = input.claim;
    try {
      await this.deps.billing!.setOrganizationPayer({
        organizationId: input.organizationId,
        payer: { kind: target.kind, ...(target.payerOrganizationId ? { payerOrganizationId: target.payerOrganizationId } : {}) },
        idempotencyKey: `payer:${input.organizationId}:${revision}`,
      });
    } catch (error: unknown) {
      console.warn("[fleet] payer billing update failed", error instanceof Error ? error.name : "UnknownError");
      // An approval goes back to waiting (still decidable); an admin's own change is dropped.
      await this.deps.db.updateTable("organization_payers")
        .set(input.onFailure === "release" ? { pending_state: "waiting", applying_since: null, revision: sql`revision + 1` } : { ...CLEARED_PENDING, revision: sql`revision + 1` })
        .where("organization_id", "=", input.organizationId).where("revision", "=", revision).where("pending_state", "=", "applying")
        .execute();
      // A billing refusal with fixed copy ("Add a card for <org> first") reaches the user as is.
      if (error instanceof TeamOrgError && error.code === "conflict") throw error;
      throw new TeamOrgError("unavailable", "Billing is unavailable. Try again.");
    }
    const applied = await this.deps.db.transaction().execute(async (trx) => {
      const row = await trx.updateTable("organization_payers")
        .set({ payer_kind: target.kind, payer_organization_id: target.payerOrganizationId, ...CLEARED_PENDING, revision: sql`revision + 1` })
        .where("organization_id", "=", input.organizationId).where("revision", "=", revision).where("pending_state", "=", "applying")
        .returning("organization_id").executeTakeFirst();
      if (row) await audit(trx, input.organizationId, input.actorId, input.action, target);
      return Boolean(row);
    });
    // The claim is gone: its lease lapsed during the billing call and another approval or a new request
    // took the row. This call changed nothing, so it must not report success.
    if (!applied) throw new TeamOrgError("conflict", "Changed elsewhere");
  }

  private async resolveTarget(trx: Kysely<FdeFleetDatabase>, input: { organizationId: string; actorId: string; kind: OrganizationPayerKind; actorIsCustomerAdmin: boolean }): Promise<Target> {
    if (input.kind === "customer") return { kind: "customer", payerOrganizationId: null };
    // The FDE org that re-bills: the requester's own org, or for a customer admin the one FDE org serving them.
    const engagements = await trx.selectFrom("organization_fde_engagements").select(["fde_actor_id", "home_organization_id"])
      .where("organization_id", "=", input.organizationId).where("state", "in", ["active", "readonly"]).where("home_organization_id", "is not", null)
      .execute();
    const homes = new Set((input.actorIsCustomerAdmin ? engagements : engagements.filter((row) => row.fde_actor_id === input.actorId)).map((row) => row.home_organization_id!));
    if (homes.size !== 1) throw new TeamOrgError("conflict", homes.size === 0 ? "No FDE organization serves this customer" : "More than one FDE organization serves this customer");
    return { kind: "fde_org", payerOrganizationId: [...homes][0]! };
  }

  private async row(organizationId: string): Promise<Row> {
    const row = await this.deps.db.selectFrom("organization_payers")
      .select(["payer_kind", "payer_organization_id", "pending_kind", "pending_payer_organization_id", "pending_requested_by", "pending_expires_at", "pending_state", "applying_since", "revision"])
      .where("organization_id", "=", organizationId).executeTakeFirst();
    if (!row) {
      return { payer_kind: "customer", payer_organization_id: null, pending_kind: null, pending_payer_organization_id: null, pending_requested_by: null, pending_expires_at: null, pending_state: null, applying_since: null, revision: 1 };
    }
    return { ...row, revision: Number(row.revision) };
  }

  private livePending(row: Row): (Target & { expiresAt: Date }) | null {
    if (!row.pending_kind || !row.pending_expires_at) return null;
    // Past its 7 days a request is gone unless a claim on it is still inside its lease (same test as requestChange).
    const now = this.now().getTime();
    const claimHeld = row.pending_state === "applying" && row.applying_since !== null && row.applying_since.getTime() >= now - APPLY_LEASE_MS;
    if (row.pending_expires_at.getTime() <= now && !claimHeld) return null;
    return { kind: row.pending_kind, payerOrganizationId: row.pending_payer_organization_id, expiresAt: row.pending_expires_at };
  }

  private async orgNames(organizationIds: readonly string[]): Promise<Map<string, string>> {
    if (organizationIds.length === 0) return new Map();
    const rows = await this.deps.db.selectFrom("organizations").select(["organization_id", "name"])
      .where("organization_id", "in", [...new Set(organizationIds)]).execute();
    return new Map(rows.map((row) => [row.organization_id, row.name]));
  }
}

const CLEARED_PENDING = {
  pending_kind: null,
  pending_payer_organization_id: null,
  pending_requested_by: null,
  pending_expires_at: null,
  pending_state: null,
  applying_since: null,
} as const;

/**
 * A customer admin: an active, unquarantined `org:admin` who has never had an FDE engagement on the org (any state,
 * ended included), matching `fleetPermissionsFor`, which never lets a past or present FDE decide.
 */
export async function hasCustomerAdmin(db: Kysely<FdeFleetDatabase>, organizationId: string): Promise<boolean> {
  const row = await db.selectFrom("organization_memberships as m")
    .select("m.actor_id")
    .where("m.organization_id", "=", organizationId).where("m.state", "=", "active").where("m.role", "=", "org:admin")
    .where("m.quarantined", "=", false)
    .where(({ not, exists, selectFrom }) => not(exists(
      selectFrom("organization_fde_engagements as e").select("e.fde_actor_id")
        .whereRef("e.organization_id", "=", "m.organization_id").whereRef("e.fde_actor_id", "=", "m.actor_id"),
    )))
    .limit(1).executeTakeFirst();
  return Boolean(row);
}

async function audit(trx: Kysely<FdeFleetDatabase>, organizationId: string, actorId: string, action: "fleet.payer.requested" | "fleet.payer.approved" | "fleet.payer.changed", target: Target) {
  await recordOrgAudit(trx as unknown as Kysely<TeamOrgDatabase>, {
    organizationId, actorId, action, subjectRef: organizationId,
    detail: { kind: target.kind, ...(target.payerOrganizationId ? { payerOrganizationId: target.payerOrganizationId } : {}) },
  });
}
