import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import { createDefaultOsViewDocument, type OsViewDocument } from "@matrix-os/contracts";
import { WorkComputerQuoteSchema, type DesktopMove, type WorkComputerAllocation, type WorkComputerProvisioner } from "@matrix-os/contracts/work-computers";
import { z } from "zod/v4";
import { RabbitError } from "../rabbits/errors.js";
import { EMPLOYEE_PREDICATE, LIVE_ORG_EMPLOYEE } from "../rabbits/repository.js";
import { workComputerTarget } from "./provider.js";

type Subject = { organizationId: string; rabbitId: string };
type Destination = Subject & { computerId: string };
type Desktop = OsViewDocument["desktop"] & { apps: OsViewDocument["apps"]; revision: number };
type Quote = z.infer<typeof WorkComputerQuoteSchema>;
type Lease = { machineId?: string; actor: string; id: string; until: string; priorPause: string | null };
interface Employee {
  owner_id: string; home_computer_id: string | null; home_dedicated: boolean;
  paused_until: Date | null; computer_quote: Quote | null; computer_allocation: WorkComputerAllocation | null;
  development_desktop: Desktop | null; computer_control: Lease | null;
}

function scope(ref: Subject) {
  return sql`organization_id = ${ref.organizationId} AND rabbit_id = ${ref.rabbitId} AND ${LIVE_ORG_EMPLOYEE}`;
}

export async function bootstrapEmployeeComputers(db: Kysely<unknown>) {
  await db.transaction().execute(async trx => {
    await sql`SELECT pg_advisory_xact_lock(hashtext('matrix_employee_computers_schema'))`.execute(trx);
    await sql`ALTER TABLE rabbit_profiles ADD COLUMN IF NOT EXISTS computer_quote JSONB,
      ADD COLUMN IF NOT EXISTS computer_allocation JSONB, ADD COLUMN IF NOT EXISTS computer_control JSONB,
      ADD COLUMN IF NOT EXISTS development_desktop JSONB`.execute(trx);
  });
}

export class EmployeeComputerService {
  constructor(private readonly db: Kysely<unknown>, private readonly provider: WorkComputerProvisioner | null,
    private readonly now = () => new Date(), private readonly remoteMove?: (input: DesktopMove) => Promise<void>) {}

  private async employee(trx: Transaction<unknown>, ref: Subject) {
    const { rows } = await sql<Employee>`SELECT owner_id, home_computer_id, home_dedicated, paused_until, computer_quote,
      computer_allocation, computer_control, development_desktop FROM rabbit_profiles WHERE ${scope(ref)} FOR UPDATE`.execute(trx);
    if (!rows[0]) throw new RabbitError("not_found");
    return rows[0];
  }

  async assign(actor: string, input: Subject & { baseRevision: number; confirmed: true }) {
    if (!input.confirmed) throw new RabbitError("forbidden");
    const result = await sql`UPDATE rabbit_profiles SET scope = 'org', organization_id = ${input.organizationId},
      revision = revision + 1, updated_at = now()
      WHERE owner_id = ${actor} AND rabbit_id = ${input.rabbitId} AND revision = ${input.baseRevision}
        AND scope = 'personal' AND organization_id IS NULL AND archived_at IS NULL AND NOT is_matrix_rabbit
        AND (${EMPLOYEE_PREDICATE}) RETURNING rabbit_id`.execute(this.db);
    if (!result.rows.length) throw new RabbitError("not_found");
    return { assigned: true as const };
  }

  async quote(actor: string, input: Subject & { payer: "owner" | "organization" }): Promise<Quote> {
    return this.db.transaction().execute(async trx => {
      const row = await this.employee(trx, input);
      if (row.owner_id !== actor) throw new RabbitError("forbidden");
      if (row.home_computer_id && row.home_dedicated) throw new RabbitError("conflict");
      if (!this.provider) throw new RabbitError("unavailable");
      const target = workComputerTarget("employee", actor, input.rabbitId, input.organizationId);
      const price = await this.provider.price(target, input.payer);
      const quote = WorkComputerQuoteSchema.parse({ ...price, quoteId: randomUUID(), expiresAt: new Date(+this.now() + 600_000).toISOString() });
      await sql`UPDATE rabbit_profiles SET computer_quote = ${JSON.stringify(quote)}::jsonb WHERE ${scope(input)}`.execute(trx);
      return quote;
    });
  }

  async approve(actor: string, input: Subject & { quoteId: string; approved: true }) {
    return this.db.transaction().execute(async trx => {
      const row = await this.employee(trx, input);
      if (row.owner_id !== actor || input.approved !== true) throw new RabbitError("forbidden");
      const quote = row.computer_quote;
      if (!quote || quote.quoteId !== input.quoteId) throw new RabbitError("conflict");
      if (row.computer_allocation && row.home_computer_id === row.computer_allocation.computerId) return row.computer_allocation;
      if (+this.now() >= Date.parse(quote.expiresAt) || (row.home_computer_id && row.home_dedicated)) throw new RabbitError("conflict");
      if (!this.provider) throw new RabbitError("unavailable");
      const target = workComputerTarget("employee", actor, input.rabbitId, input.organizationId);
      const allocation = await this.provider.allocate(target, quote);
      const initial = createDefaultOsViewDocument();
      const desktop = allocation.provider === "development" ? { ...initial.desktop, apps: initial.apps, revision: 1 } : null;
      await sql`UPDATE rabbit_profiles SET home_computer_id = ${allocation.computerId}, home_dedicated = true,
        computer_allocation = ${JSON.stringify(allocation)}::jsonb, development_desktop = ${JSON.stringify(desktop)}::jsonb,
        revision = revision + 1, updated_at = now() WHERE ${scope(input)}`.execute(trx);
      return allocation;
    });
  }

  private async destination(trx: Transaction<unknown>, ref: Destination) {
    const row = await this.employee(trx, ref);
    if (!row.home_dedicated || row.home_computer_id !== ref.computerId) throw new RabbitError("not_found");
    return row;
  }

  async resolve(actor: string, ref: Subject) {
    return this.db.transaction().execute(async trx => {
      const row = await this.employee(trx, ref);
      const id = row.home_dedicated ? row.home_computer_id : null;
      const slot = id?.replace(/^computer:/, "") ?? null;
      if (slot && !/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(slot)) throw new RabbitError("unavailable");
      const development = !!id && row.computer_allocation?.computerId === id && row.computer_allocation.provider === "development";
      const allocation = row.computer_allocation?.computerId === id ? row.computer_allocation : null;
      const price = allocation ? row.computer_quote : null;
      let status: "running" | "provisioning" | "unavailable" | null = allocation?.status ?? null;
      if (allocation?.status === "provisioning" && this.provider?.status) {
        status = await this.provider.status(workComputerTarget("employee", row.owner_id, ref.rabbitId, ref.organizationId), allocation.machineId);
        if (status === "running") await sql`UPDATE rabbit_profiles SET computer_allocation = jsonb_set(computer_allocation, '{status}', '"running"'::jsonb)
          WHERE ${scope(ref)}`.execute(trx);
      }
      return { computerId: id, slot, development, size: price?.size ?? null, region: price?.region ?? null, ownerId: row.owner_id, machineId: row.computer_allocation?.computerId === id ? row.computer_allocation.machineId : null,
        canTakeControl: row.owner_id === actor && (development || !!this.remoteMove), canFund: row.owner_id === actor && !!this.provider,
        status };
    });
  }

  async watch(actor: string, ref: Destination) {
    return this.db.transaction().execute(async trx => {
      const row = await this.destination(trx, ref);
      if (!row.development_desktop || row.computer_allocation?.computerId !== ref.computerId) throw new RabbitError("unavailable");
      return { computerId: ref.computerId, ...row.development_desktop, canControl: row.owner_id === actor };
    });
  }

  async takeControl(actor: string, ref: Destination & { machineId?: string }) {
    return this.db.transaction().execute(async trx => {
      const row = await this.destination(trx, ref);
      if (row.owner_id !== actor) throw new RabbitError("forbidden");
      const local = row.computer_allocation?.provider === "development" && row.computer_allocation.computerId === ref.computerId;
      if (local ? !row.development_desktop : !this.remoteMove || !ref.machineId ||
        (row.computer_allocation?.computerId === ref.computerId && ref.machineId !== row.computer_allocation.machineId)) {
        throw new RabbitError("unavailable");
      }
      const previous = row.computer_control;
      const now = +this.now();
      if (previous && Date.parse(previous.until) > now) throw new RabbitError("conflict");
      const slot = ref.computerId.replace(/^computer:/, "");
      await sql`SELECT pg_advisory_xact_lock(hashtext(${actor}), hashtext(${slot}))`.execute(trx);
      const competing = await sql`SELECT 1 FROM rabbit_profiles WHERE owner_id = ${actor} AND archived_at IS NULL
        AND home_computer_id IN (${slot}, ${"computer:" + slot}) AND computer_control IS NOT NULL
        AND (computer_control->>'until')::timestamptz > ${new Date(now).toISOString()}::timestamptz LIMIT 1`.execute(trx);
      if (competing.rows.length) throw new RabbitError("conflict");
      const leaseId = randomUUID();
      const expiresAt = new Date(now + 120_000).toISOString();
      const priorPause = row.paused_until && +new Date(row.paused_until) > now ? new Date(row.paused_until).toISOString() : null;
      const lease: Lease = { ...(!local ? { machineId: ref.machineId } : {}), actor, id: leaseId, until: expiresAt, priorPause };
      // The scheduler and broker check this same pause before taking employee work.
      await sql`UPDATE rabbit_profiles SET computer_control = ${JSON.stringify(lease)}::jsonb,
        paused_until = GREATEST(paused_until, ${expiresAt}::timestamptz), revision = revision + 1 WHERE ${scope(ref)}`.execute(trx);
      return { leaseId, expiresAt };
    });
  }

  async leave(actor: string, ref: Destination & { leaseId: string }) {
    return this.db.transaction().execute(async trx => {
      const row = await this.destination(trx, ref);
      const lease = row.computer_control;
      if (!lease || lease.actor !== actor || lease.id !== ref.leaseId) throw new RabbitError("forbidden");
      await sql`UPDATE rabbit_profiles SET computer_control = NULL,
        paused_until = CASE WHEN paused_until = ${lease.until}::timestamptz THEN ${lease.priorPause}::timestamptz ELSE paused_until END,
        revision = revision + 1 WHERE ${scope(ref)}`.execute(trx);
      return { released: true as const };
    });
  }

  async move(actor: string, ref: Destination & { leaseId: string; revision: number; icon: string; x: number; y: number }) {
    return this.db.transaction().execute(async trx => {
      const row = await this.destination(trx, ref);
      const lease = row.computer_control;
      if (!lease || lease.actor !== actor || lease.id !== ref.leaseId || Date.parse(lease.until) <= +this.now()) throw new RabbitError("forbidden");
      if (lease.machineId) {
        if (!this.remoteMove) throw new RabbitError("unavailable");
        // Leave and reassignment wait for this row lock while the destination applies its revision-checked edit.
        await this.remoteMove({ ownerId: actor, machineId: lease.machineId, runtimeSlot: ref.computerId.replace(/^computer:/, ""),
          organizationId: ref.organizationId, mutationId: randomUUID(), revision: ref.revision, icon: ref.icon, x: ref.x, y: ref.y,
          expiresAt: new Date(Math.min(Date.parse(lease.until), +this.now() + 5000)).toISOString() });
        return { moved: true as const };
      }
      const desktop = row.development_desktop;
      if (!desktop || !desktop.icons.some(icon => icon.path === ref.icon)) throw new RabbitError("not_found");
      if (desktop.revision !== ref.revision) throw new RabbitError("conflict");
      const updated = { ...desktop, revision: desktop.revision + 1,
        icons: desktop.icons.map(icon => icon.path === ref.icon ? { ...icon, x: ref.x, y: ref.y } : icon) };
      await sql`UPDATE rabbit_profiles SET development_desktop = ${JSON.stringify(updated)}::jsonb WHERE ${scope(ref)}`.execute(trx);
      return { moved: true as const };
    });
  }
}
