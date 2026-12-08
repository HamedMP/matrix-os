/**
 * FDE handover and leave (spec 2789 R-47, layer D6). Moves what the FDE holds in a customer org to a
 * customer admin in four steps: computers, templates, integrations, engagement. Each step is recorded in
 * `steps` in the same transaction as its database work, so a step never runs twice; a network step
 * (integrations, machine owner transfer) runs outside any transaction with a stable idempotency key and is
 * recorded afterwards. A run holds a lease; a run that stops (crash, failed step) is picked up again by
 * `resumeStalled` at the first unfinished step. Read-only access, if kept, ends after 30 days.
 */
import { randomUUID } from "node:crypto";
import type { Handover, HandoverInput, HandoverPreview, HandoverStepName } from "@matrix-os/contracts";
import { sql, type Kysely, type Selectable } from "kysely";
import { recordOrgAudit } from "../team/audit.js";
import type { TeamOrgDatabase } from "../team/database.js";
import { TeamOrgError } from "../team/http.js";
import type { FdeFleetDatabase, OrganizationHandoversTable } from "./database.js";

export const HANDOVER_READONLY_MS = 30 * 24 * 60 * 60_000;
export const HANDOVER_LEASE_MS = 2 * 60_000;
export const HANDOVER_MAX_ATTEMPTS = 5;
const STEPS: readonly HandoverStepName[] = ["computers", "templates", "integrations", "engagement"];

/** Moves the FDE's integrations to the new owner (C2 connector registry); returns how many moved. Idempotent per key. */
export interface HandoverIntegrations {
  transfer(input: { organizationId: string; fromActorId: string; toActorId: string; idempotencyKey: string }): Promise<number>;
}

/** Changes a created computer's owner (platform machine ownership). Idempotent per key. */
export interface HandoverMachines {
  transferOwner(input: { machineId: string; fromActorId: string; toActorId: string; idempotencyKey: string }): Promise<void>;
}

type Row = Selectable<OrganizationHandoversTable>;
type StepRecord = { state: "done" | "failed"; count?: number; notTracked?: true };

export class FdeHandovers {
  private readonly now: () => Date;

  constructor(private readonly deps: {
    db: Kysely<FdeFleetDatabase>;
    integrations?: HandoverIntegrations;
    machines?: HandoverMachines;
    resolveNames?(actorIds: readonly string[]): Promise<Map<string, string>>;
    now?: () => Date;
  }) {
    this.now = deps.now ?? (() => new Date());
  }

  async preview(organizationId: string, actorId: string): Promise<HandoverPreview> {
    const db = this.deps.db;
    const [organization, admins, computers, templates, blockedReason, latest] = await Promise.all([
      db.selectFrom("organizations").select("name").where("organization_id", "=", organizationId).executeTakeFirst(),
      customerAdmins(db, organizationId),
      heldItems(db, organizationId, actorId).select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow(),
      sourceTemplates(db, organizationId).select((eb) => eb.fn.count<string>("t.template_id").distinct().as("n")).executeTakeFirstOrThrow(),
      this.blockedReason(organizationId),
      db.selectFrom("organization_handovers").selectAll().where("organization_id", "=", organizationId).orderBy("created_at", "desc").limit(1).executeTakeFirst(),
    ]);
    if (!organization) throw new TeamOrgError("not_found", "Organization not found");
    const names = await this.names([...admins, ...(latest ? [latest.to_actor_id] : [])]);
    return {
      organizationName: organization.name,
      candidates: admins.slice(0, 200).map((id) => ({ actorId: id, name: names.get(id) ?? id })),
      computers: Number(computers.n),
      templates: Number(templates.n),
      blockedReason: blockedReason ?? (admins.length === 0 ? "Invite a customer admin first" : null),
      latest: latest ? this.toHandover(latest, names) : null,
    };
  }

  /**
   * Starts (or, for a known idempotency key, resumes) a handover. The caller has checked that the
   * actor is an active FDE here and that the session passed step-up.
   */
  async start(input: HandoverInput & { organizationId: string; actorId: string }): Promise<Handover> {
    const existing = await this.byKey(input.organizationId, input.idempotencyKey);
    if (existing) {
      if (existing.from_actor_id !== input.actorId) throw new TeamOrgError("conflict", "Changed elsewhere");
      return this.run(existing.handover_id);
    }
    const organization = await this.deps.db.selectFrom("organizations").select("name").where("organization_id", "=", input.organizationId).executeTakeFirst();
    if (!organization) throw new TeamOrgError("not_found", "Organization not found");
    const blocked = await this.blockedReason(input.organizationId);
    if (blocked) throw new TeamOrgError("conflict", blocked);
    if (input.confirmName.trim() !== organization.name.trim()) throw new TeamOrgError("invalid", "Type the organization name to confirm");
    if (!(await customerAdmins(this.deps.db, input.organizationId)).includes(input.toActorId)) {
      throw new TeamOrgError("invalid", "The new owner must be an admin of this organization");
    }
    const handoverId = randomUUID();
    try {
      await this.deps.db.insertInto("organization_handovers").values({
        handover_id: handoverId,
        organization_id: input.organizationId,
        from_actor_id: input.actorId,
        to_actor_id: input.toActorId,
        state: "prepared",
        steps: "{}",
        keep_readonly: input.keepReadonly,
        idempotency_key: input.idempotencyKey,
        created_at: this.now(),
        updated_at: this.now(),
      }).onConflict((conflict) => conflict.columns(["organization_id", "idempotency_key"]).doNothing()).execute();
    } catch (error: unknown) {
      if ((error as { code?: unknown }).code === "23505") throw new TeamOrgError("conflict", "A handover is already in progress");
      throw error;
    }
    const row = await this.byKey(input.organizationId, input.idempotencyKey);
    if (!row || row.from_actor_id !== input.actorId) throw new TeamOrgError("conflict", "Changed elsewhere");
    return this.run(row.handover_id);
  }

  /** Picks up handovers whose run stopped (crash or failed step) once their lease lapsed. */
  async resumeStalled(limit = 20): Promise<number> {
    const stalled = await this.deps.db.selectFrom("organization_handovers").select("handover_id")
      .where("state", "in", ["prepared", "executing"])
      .where((eb) => eb.or([eb("lease_until", "is", null), eb("lease_until", "<", this.now())]))
      .orderBy("updated_at").limit(limit).execute();
    let resumed = 0;
    for (const { handover_id } of stalled) {
      try {
        if ((await this.run(handover_id)).state === "completed") resumed += 1;
      } catch (error: unknown) {
        console.warn("[fleet] handover resume failed", error instanceof Error ? error.name : "UnknownError");
      }
    }
    return resumed;
  }

  /** Ends read-only engagements past their 30 days. Access already stops at readonly_until; this records it. */
  async endExpiredReadonly(): Promise<number> {
    const ended = await this.deps.db.updateTable("organization_fde_engagements")
      .set({ state: "ended", revision: sql`revision + 1` })
      .where("state", "=", "readonly").where("readonly_until", "<=", this.now())
      .returning("fde_actor_id").execute();
    return ended.length;
  }

  private async run(handoverId: string): Promise<Handover> {
    const now = this.now();
    const claimed = await this.deps.db.updateTable("organization_handovers")
      .set({ state: "executing", lease_until: new Date(now.getTime() + HANDOVER_LEASE_MS), attempts: sql`attempts + 1`, updated_at: now })
      .where("handover_id", "=", handoverId).where("state", "in", ["prepared", "executing"])
      .where((eb) => eb.or([eb("lease_until", "is", null), eb("lease_until", "<", now)]))
      .returningAll().executeTakeFirst();
    if (!claimed) return this.read(handoverId); // completed, failed, or another run holds the lease
    if (Number(claimed.attempts) > HANDOVER_MAX_ATTEMPTS) {
      await this.deps.db.updateTable("organization_handovers").set({ state: "failed", lease_until: null, updated_at: now }).where("handover_id", "=", handoverId).execute();
      return this.read(handoverId);
    }
    const steps = claimed.steps ?? {};
    for (const step of STEPS) {
      if (steps[step]?.state === "done") continue;
      try {
        await this.runStep(claimed, step);
      } catch (error: unknown) {
        console.warn(`[fleet] handover step ${step} failed`, error instanceof Error ? error.name : "UnknownError");
        await this.deps.db.updateTable("organization_handovers")
          .set({ steps: sql`steps || ${JSON.stringify({ [step]: { state: "failed" } })}::jsonb`, lease_until: null, updated_at: this.now() })
          .where("handover_id", "=", handoverId).where("state", "=", "executing").execute();
        throw new TeamOrgError("unavailable", "Handover paused. It resumes on its own shortly.");
      }
    }
    return this.read(handoverId);
  }

  private async runStep(row: Row, step: HandoverStepName): Promise<void> {
    const key = `handover:${row.handover_id}:${step}`;
    if (step === "computers") {
      // Created computers change owner first (network, outside the transaction); then every held item moves.
      const created = await heldItems(this.deps.db, row.organization_id, row.from_actor_id).where("i.machine_id", "is not", null).select("i.machine_id").execute();
      if (created.length > 0 && !this.deps.machines) throw new TeamOrgError("unavailable", "Computer ownership can't be moved yet");
      for (const item of created) {
        await this.deps.machines!.transferOwner({ machineId: item.machine_id!, fromActorId: row.from_actor_id, toActorId: row.to_actor_id, idempotencyKey: `${key}:${item.machine_id}` });
      }
      await this.recordInTransaction(row, step, async (trx) => {
        const moved = await trx.updateTable("fleet_batch_items")
          .set({ assigned_actor_id: row.to_actor_id, updated_at: this.now() })
          .where("assigned_actor_id", "=", row.from_actor_id)
          .where("batch_id", "in", (eb) => eb.selectFrom("fleet_batches").select("batch_id").where("organization_id", "=", row.organization_id))
          .returning("batch_id").execute();
        return { state: "done", count: moved.length };
      });
      return;
    }
    if (step === "templates") {
      await this.recordInTransaction(row, step, async (trx) => {
        const sources = await sourceTemplates(trx, row.organization_id).select(["t.template_id", "t.name", "t.body"]).distinct().execute();
        for (const source of sources) {
          await trx.insertInto("fleet_templates").values({
            template_id: randomUUID(),
            owner_organization_id: row.organization_id,
            name: source.name,
            body: JSON.stringify(source.body),
            created_by: row.to_actor_id,
            source_template_id: source.template_id,
          }).onConflict((conflict) => conflict.columns(["owner_organization_id", "source_template_id"]).where("source_template_id", "is not", null).doNothing()).execute();
        }
        return { state: "done", count: sources.length };
      });
      return;
    }
    if (step === "integrations") {
      // Until the connector registry exists Matrix cannot see the FDE's integrations: say so, never "moved".
      const count = this.deps.integrations
        ? await this.deps.integrations.transfer({ organizationId: row.organization_id, fromActorId: row.from_actor_id, toActorId: row.to_actor_id, idempotencyKey: key })
        : 0;
      await this.recordInTransaction(row, step, async () => (this.deps.integrations ? { state: "done", count } : { state: "done", count: 0, notTracked: true }));
      return;
    }
    const readonlyUntil = row.keep_readonly ? new Date(this.now().getTime() + HANDOVER_READONLY_MS) : null;
    await this.recordInTransaction(row, step, async (trx) => {
      await trx.updateTable("organization_fde_engagements")
        .set({ state: row.keep_readonly ? "readonly" : "ended", readonly_until: readonlyUntil, revision: sql`revision + 1` })
        .where("organization_id", "=", row.organization_id).where("fde_actor_id", "=", row.from_actor_id).where("state", "in", ["active", "readonly"])
        .execute();
      const steps = (await trx.selectFrom("organization_handovers").select("steps").where("handover_id", "=", row.handover_id).executeTakeFirstOrThrow()).steps;
      await recordOrgAudit(trx as unknown as Kysely<TeamOrgDatabase>, {
        organizationId: row.organization_id, actorId: row.from_actor_id, action: "fleet.handover.completed", subjectRef: row.handover_id,
        detail: { to: row.to_actor_id, computers: steps.computers?.count ?? 0, templates: steps.templates?.count ?? 0, keepReadonly: row.keep_readonly },
      });
      return { state: "done" };
    }, { state: "completed", readonly_until: readonlyUntil, lease_until: null });
  }

  /** Runs one step's database work and records the step in one transaction, only while this run holds the handover. */
  private async recordInTransaction(
    row: Row,
    step: HandoverStepName,
    work: (trx: Kysely<FdeFleetDatabase>) => Promise<StepRecord>,
    finish?: { state: "completed"; readonly_until: Date | null; lease_until: null },
  ): Promise<void> {
    await this.deps.db.transaction().execute(async (trx) => {
      const held = await trx.selectFrom("organization_handovers").select("steps")
        .where("handover_id", "=", row.handover_id).where("state", "=", "executing").forUpdate().executeTakeFirst();
      if (!held) throw new TeamOrgError("conflict", "Changed elsewhere");
      if (held.steps?.[step]?.state === "done") return;
      const record = await work(trx);
      await trx.updateTable("organization_handovers")
        .set({ steps: sql`steps || ${JSON.stringify({ [step]: record })}::jsonb`, updated_at: this.now(), ...(finish ?? {}) })
        .where("handover_id", "=", row.handover_id).execute();
    });
  }

  private async blockedReason(organizationId: string): Promise<string | null> {
    const payer = await this.deps.db.selectFrom("organization_payers").select("payer_kind").where("organization_id", "=", organizationId).executeTakeFirst();
    return payer?.payer_kind === "fde_org" ? "Move billing to the customer first" : null;
  }

  /** A handover this actor already started with this key, if any (a replay resumes it without new checks). */
  async findOwn(organizationId: string, actorId: string, idempotencyKey: string): Promise<boolean> {
    const row = await this.byKey(organizationId, idempotencyKey);
    return row?.from_actor_id === actorId;
  }

  private async byKey(organizationId: string, idempotencyKey: string) {
    return this.deps.db.selectFrom("organization_handovers").selectAll()
      .where("organization_id", "=", organizationId).where("idempotency_key", "=", idempotencyKey).executeTakeFirst();
  }

  private async read(handoverId: string): Promise<Handover> {
    const row = await this.deps.db.selectFrom("organization_handovers").selectAll().where("handover_id", "=", handoverId).executeTakeFirstOrThrow();
    return this.toHandover(row, await this.names([row.to_actor_id]));
  }

  private async names(actorIds: readonly string[]): Promise<Map<string, string>> {
    if (!this.deps.resolveNames || actorIds.length === 0) return new Map();
    try {
      return await this.deps.resolveNames([...new Set(actorIds)]);
    } catch (error: unknown) {
      console.warn("[fleet] handover names unavailable", error instanceof Error ? error.name : "UnknownError");
      return new Map();
    }
  }

  private toHandover(row: Row, names: Map<string, string>): Handover {
    const steps = row.steps ?? {};
    const name = names.get(row.to_actor_id);
    return {
      handoverId: row.handover_id,
      state: row.state,
      toActorId: row.to_actor_id,
      ...(name ? { toName: name.slice(0, 200) } : {}),
      keepReadonly: row.keep_readonly,
      ...(row.readonly_until ? { readonlyUntil: row.readonly_until.toISOString() } : {}),
      steps: STEPS.map((step) => {
        const record = steps[step];
        if (!record) return { step, state: "pending" as const };
        return { step, state: record.state, ...(record.count !== undefined && step !== "engagement" ? { count: record.count } : {}), ...(record.notTracked ? { notTracked: true as const } : {}) };
      }),
    };
  }
}

/** Customer admins: active, unquarantined `org:admin` members who were never FDEs here, as in `hasCustomerAdmin`. */
async function customerAdmins(db: Kysely<FdeFleetDatabase>, organizationId: string): Promise<string[]> {
  const rows = await db.selectFrom("organization_memberships as m").select("m.actor_id")
    .where("m.organization_id", "=", organizationId).where("m.state", "=", "active").where("m.role", "=", "org:admin")
    .where("m.quarantined", "=", false)
    .where(({ not, exists, selectFrom }) => not(exists(
      selectFrom("organization_fde_engagements as e").select("e.fde_actor_id")
        .whereRef("e.organization_id", "=", "m.organization_id").whereRef("e.fde_actor_id", "=", "m.actor_id"),
    )))
    .orderBy("m.actor_id").limit(200).execute();
  return rows.map((row) => row.actor_id);
}

function heldItems(db: Kysely<FdeFleetDatabase>, organizationId: string, actorId: string) {
  return db.selectFrom("fleet_batch_items as i")
    .innerJoin("fleet_batches as b", "b.batch_id", "i.batch_id")
    .where("b.organization_id", "=", organizationId).where("i.assigned_actor_id", "=", actorId);
}

/** Templates from outside the org (the FDE's home org) that this org's batches were built from. */
function sourceTemplates(db: Kysely<FdeFleetDatabase>, organizationId: string) {
  return db.selectFrom("fleet_templates as t")
    .where("t.owner_organization_id", "!=", organizationId).where("t.deleted_at", "is", null)
    .where("t.template_id", "in", (eb) => eb.selectFrom("fleet_batches").select("template_id").where("organization_id", "=", organizationId));
}
