/**
 * Customer fleet read (spec 2789 R-45, layer D4). Rows are the batch items of the org,
 * joined to the machines once created. A computer is healthy only while it reports in;
 * "healthy" over zero computers never appears (the summary counts are what they are).
 * CPU stays null until host metrics exist (2731 / #3901).
 */
import type { FleetComputerRow, FleetView } from "@matrix-os/contracts";
import type { Kysely } from "kysely";
import type { FdeFleetDatabase } from "./database.js";

export const FLEET_PAGE_LIMIT = 100;
const STALE_MS = 2 * 60_000;

interface MachinesTable {
  machine_id: string;
  handle: string;
  status: string;
  confirmed_bundle_version: string | null;
  target_bundle_version: string | null;
  last_seen_at: string | null;
  deleted_at: string | null;
}
type FleetReadDatabase = FdeFleetDatabase & { user_machines: MachinesTable };

function encodeCursor(batchId: string, ordinal: number): string {
  return Buffer.from(`${batchId}:${ordinal}`, "utf8").toString("base64url");
}

function decodeCursor(cursor: string): { batchId: string; ordinal: number } | null {
  const [batchId, ordinal] = Buffer.from(cursor, "base64url").toString("utf8").split(":");
  return batchId && /^[0-9a-f-]{36}$/.test(batchId) && ordinal && /^\d{1,3}$/.test(ordinal) ? { batchId, ordinal: Number(ordinal) } : null;
}

export async function readFleet(db: Kysely<FdeFleetDatabase>, input: {
  organizationId: string;
  cursor?: string;
  now: Date;
  resolveNames?(actorIds: readonly string[]): Promise<Map<string, string>>;
}): Promise<FleetView | "invalid_cursor"> {
  const fleet = db as unknown as Kysely<FleetReadDatabase>;
  const after = input.cursor ? decodeCursor(input.cursor) : null;
  if (input.cursor && !after) return "invalid_cursor";
  const base = fleet.selectFrom("fleet_batch_items as i")
    .innerJoin("fleet_batches as b", "b.batch_id", "i.batch_id")
    .leftJoin("user_machines as m", (join) => join.onRef("m.machine_id", "=", "i.machine_id").on("m.deleted_at", "is", null))
    .where("b.organization_id", "=", input.organizationId);
  let page = base.select([
    "i.batch_id", "i.ordinal", "i.state", "i.assigned_actor_id", "i.assigned_email",
    "m.handle", "m.status as machine_status", "m.confirmed_bundle_version", "m.target_bundle_version", "m.last_seen_at",
  ]).orderBy("i.batch_id").orderBy("i.ordinal").limit(FLEET_PAGE_LIMIT + 1);
  if (after) page = page.where((eb) => eb.or([eb("i.batch_id", ">", after.batchId), eb.and([eb("i.batch_id", "=", after.batchId), eb("i.ordinal", ">", after.ordinal)])]));
  const rows = await page.execute();
  const visible = rows.slice(0, FLEET_PAGE_LIMIT);
  const names = input.resolveNames
    ? await input.resolveNames([...new Set(visible.map((row) => row.assigned_actor_id).filter((id): id is string => Boolean(id)))])
    : new Map<string, string>();
  const now = input.now.getTime();
  const statusOf = (row: { state: string; machine_status: string | null; confirmed_bundle_version: string | null; target_bundle_version: string | null; last_seen_at: string | Date | null }): FleetComputerRow["status"] => {
    if (row.state === "queued") return "waiting";
    if (row.state === "creating") return "creating";
    if (row.state === "failed" || !row.machine_status) return "failed";
    if (row.target_bundle_version && row.target_bundle_version !== row.confirmed_bundle_version) return "updating";
    const seen = row.last_seen_at ? new Date(row.last_seen_at).getTime() : 0;
    return row.machine_status === "running" && now - seen <= STALE_MS ? "healthy" : "offline";
  };
  const mapped: FleetComputerRow[] = visible.map((row) => ({
    key: `${row.batch_id}:${row.ordinal}`,
    computer: row.handle ?? null,
    person: row.assigned_actor_id ? names.get(row.assigned_actor_id) ?? "Member" : row.assigned_email ?? "Shared",
    status: statusOf(row),
    version: row.confirmed_bundle_version ?? null,
    cpuPercent: null,
    aiThisMonthUsd: null,
    lastSeenAt: row.last_seen_at ? new Date(row.last_seen_at).toISOString() : null,
  }));
  // Summary over the whole fleet (bounded: at most 3 active batches × 100, plus history).
  const all = await base.select(["i.state", "m.status as machine_status", "m.confirmed_bundle_version", "m.target_bundle_version", "m.last_seen_at"]).limit(5_000).execute();
  const statuses = all.map(statusOf);
  const count = (status: FleetComputerRow["status"]) => statuses.filter((entry) => entry === status).length;
  const versions = new Map<string, number>();
  for (const row of all) if (row.confirmed_bundle_version) versions.set(row.confirmed_bundle_version, (versions.get(row.confirmed_bundle_version) ?? 0) + 1);
  const top = [...versions.entries()].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0];
  const existing = statuses.filter((status) => status === "healthy" || status === "updating" || status === "offline").length;
  return {
    summary: {
      computers: existing,
      healthy: count("healthy"),
      offline: count("offline"),
      waiting: count("waiting") + count("creating"),
      failed: count("failed"),
      version: top ? { current: top[0], onCurrent: top[1], other: existing - top[1] } : null,
      needsYou: count("failed") + count("offline"),
    },
    rows: mapped,
    ...(rows.length > FLEET_PAGE_LIMIT && visible.length > 0 ? { nextCursor: encodeCursor(visible.at(-1)!.batch_id, visible.at(-1)!.ordinal) } : {}),
    observedAt: input.now.toISOString(),
  };
}
