/**
 * `usage.orgRoi` (spec 2789 R-10, layer A4; WS-11 builds it with WS-15 review per Q7): the org's
 * members' settled Matrix AI spend for one month, read-only from the funded-AI reservations
 * (`status = 'settled'`, `actual_microusd`, by `settled_at`). Facts only, no estimated savings.
 * The ledger is per person, so a member's personal use is included; the response says so.
 */
import type { OrgUsage } from "@matrix-os/contracts";
import { sql, type Kysely } from "kysely";
import type { TeamOrgDatabase } from "./database.js";

const MAX_MEMBERS = 2_000;

export function currentMonth(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthBounds(month: string): { start: string; end: string } {
  const [year, value] = month.split("-").map(Number) as [number, number];
  return { start: new Date(Date.UTC(year, value - 1, 1)).toISOString(), end: new Date(Date.UTC(year, value, 1)).toISOString() };
}

export async function readOrgUsage(db: Kysely<TeamOrgDatabase>, input: {
  organizationId: string;
  month: string;
  now: Date;
  resolveNames?(actorIds: readonly string[]): Promise<Map<string, string>>;
}): Promise<OrgUsage> {
  const members = await db.selectFrom("organization_memberships").select("actor_id")
    .where("organization_id", "=", input.organizationId).where("state", "=", "active")
    .where("quarantined", "=", false)
    .orderBy("actor_id").limit(MAX_MEMBERS).execute();
  const ids = members.map((row) => row.actor_id);
  const { start, end } = monthBounds(input.month);
  // settled_at is ISO-8601 text; same-format text compares in time order (and uses the owner index).
  const rows = ids.length === 0 ? [] : (await sql<{ owner_id: string; micro: string; requests: string }>`
    SELECT owner_id, COALESCE(SUM(actual_microusd), 0)::text AS micro, COUNT(*)::text AS requests
    FROM ai_funded_usage_reservations
    WHERE owner_id IN (${sql.join(ids)}) AND status = 'settled' AND settled_at >= ${start} AND settled_at < ${end}
    GROUP BY owner_id`.execute(db)).rows;
  const people = rows
    .map((row) => ({ actorId: row.owner_id, spendCents: Math.round(Number(row.micro) / 10_000), requests: Number(row.requests) }))
    .filter((person) => person.requests > 0)
    .sort((a, b) => b.spendCents - a.spendCents || a.actorId.localeCompare(b.actorId));
  const names = input.resolveNames && people.length > 0 ? await input.resolveNames(people.map((person) => person.actorId)) : new Map<string, string>();
  return {
    organizationId: input.organizationId,
    month: input.month,
    totalCents: Math.round(rows.reduce((sum, row) => sum + Number(row.micro), 0) / 10_000),
    requests: people.reduce((sum, person) => sum + person.requests, 0),
    activePeople: people.length,
    memberCount: ids.length,
    people: people.map((person) => {
      const name = names.get(person.actorId);
      return { ...person, ...(name ? { name: name.slice(0, 200) } : {}) };
    }),
    includesPersonalUse: true,
    observedAt: input.now.toISOString(),
  };
}
