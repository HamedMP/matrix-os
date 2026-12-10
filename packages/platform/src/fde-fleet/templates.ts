/**
 * Fleet templates (spec 2789 R-42, layer D2): apps, agents, skills, integrations and
 * policies, owned by the FDE's own org and versioned by a revision-checked update.
 */
import { randomUUID } from "node:crypto";
import { FleetTemplateBodySchema, type FleetTemplate, type FleetTemplateBody } from "@matrix-os/contracts";
import { sql, type Kysely } from "kysely";
import { TeamOrgError } from "../team/http.js";
import type { FdeFleetDatabase } from "./database.js";

export const FLEET_TEMPLATES_PER_ORG = 100;

type Row = { template_id: string; owner_organization_id: string; name: string; body: unknown; revision: number };

function toTemplate(row: Row): FleetTemplate {
  const body = FleetTemplateBodySchema.parse(typeof row.body === "string" ? JSON.parse(row.body) : row.body);
  return { templateId: row.template_id, ownerOrganizationId: row.owner_organization_id, name: row.name, body, revision: Number(row.revision) };
}

export class FleetTemplates {
  constructor(private readonly db: Kysely<FdeFleetDatabase>) {}

  async list(ownerOrganizationId: string): Promise<FleetTemplate[]> {
    const rows = await this.db.selectFrom("fleet_templates").select(["template_id", "owner_organization_id", "name", "body", "revision"])
      .where("owner_organization_id", "=", ownerOrganizationId).where("deleted_at", "is", null)
      .orderBy("name").limit(FLEET_TEMPLATES_PER_ORG).execute();
    return rows.map(toTemplate);
  }

  async get(templateId: string): Promise<FleetTemplate | null> {
    const row = await this.db.selectFrom("fleet_templates").select(["template_id", "owner_organization_id", "name", "body", "revision"])
      .where("template_id", "=", templateId).where("deleted_at", "is", null).executeTakeFirst();
    return row ? toTemplate(row) : null;
  }

  async create(input: { ownerOrganizationId: string; name: string; body: FleetTemplateBody; actorId: string }): Promise<FleetTemplate> {
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`fleet-templates:${input.ownerOrganizationId}`}))`.execute(trx);
      const count = await trx.selectFrom("fleet_templates").select((eb) => eb.fn.countAll<string>().as("count"))
        .where("owner_organization_id", "=", input.ownerOrganizationId).where("deleted_at", "is", null).executeTakeFirstOrThrow();
      if (Number(count.count) >= FLEET_TEMPLATES_PER_ORG) throw new TeamOrgError("limit", "Too many templates");
      const row = await trx.insertInto("fleet_templates").values({
        template_id: randomUUID(), owner_organization_id: input.ownerOrganizationId, name: input.name.trim(),
        body: JSON.stringify(input.body), created_by: input.actorId,
      }).returning(["template_id", "owner_organization_id", "name", "body", "revision"]).executeTakeFirstOrThrow();
      return toTemplate(row);
    });
  }

  async update(input: { ownerOrganizationId: string; templateId: string; name: string; body: FleetTemplateBody; revision: number }): Promise<FleetTemplate> {
    const row = await this.db.updateTable("fleet_templates")
      .set({ name: input.name.trim(), body: JSON.stringify(input.body), revision: sql`revision + 1` })
      .where("template_id", "=", input.templateId).where("owner_organization_id", "=", input.ownerOrganizationId)
      .where("deleted_at", "is", null).where("revision", "=", input.revision)
      .returning(["template_id", "owner_organization_id", "name", "body", "revision"]).executeTakeFirst();
    if (row) return toTemplate(row);
    throw (await this.get(input.templateId)) ? new TeamOrgError("conflict", "Changed elsewhere") : new TeamOrgError("not_found", "Template not found");
  }
}
