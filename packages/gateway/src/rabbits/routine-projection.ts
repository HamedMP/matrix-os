import { sql, type Kysely } from "kysely";
import { BotRoutineScheduleSchema } from "@matrix-os/contracts/bots";
import { cronFiresOn, localDateIn, type RabbitRoutineBlock, type RabbitRoutineSummary } from "@matrix-os/contracts/rabbits";

interface RoutineRow { routine_id: string; bot_id: string; proposal: unknown; status: string; next_fire_at: Date | string | null }

const MAX_ROUTINES = 64;
const MAX_BLOCKS_PER_ROUTINE = 288;

function shiftDate(date: string, days: number): string {
  const at = new Date(`${date}T12:00:00.000Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/**
 * R.7 day timeline (FR-21): every routine of the owner's live rabbits that
 * fires on `date` in the viewer's time zone. Cron runs in the routine's own
 * zone; blocks are kept when their viewer-local date is `date`.
 */
export async function projectRoutineDay(db: Kysely<unknown>, input: { ownerId: string; rabbitIds: ReadonlySet<string>; date: string; tz: string }):
  Promise<{ blocks: RabbitRoutineBlock[]; frequent: RabbitRoutineSummary[] }> {
  if (input.rabbitIds.size === 0) return { blocks: [], frequent: [] };
  const ids = sql.join([...input.rabbitIds].map((id) => sql`${id}`));
  const rows = await sql<RoutineRow>`SELECT routine_id, bot_id, proposal, status, next_fire_at FROM bot_routines
    WHERE owner_id = ${input.ownerId} AND bot_id IN (${ids}) AND status <> 'archived' ORDER BY routine_id LIMIT ${MAX_ROUTINES}`.execute(db);
  const blocks: RabbitRoutineBlock[] = [];
  const frequent: RabbitRoutineSummary[] = [];
  const dayOf = localDateIn(input.tz);
  for (const row of rows.rows) {
    const proposal = row.proposal && typeof row.proposal === "object" ? row.proposal as { name?: unknown; schedule?: unknown } : {};
    const schedule = BotRoutineScheduleSchema.safeParse(proposal.schedule);
    if (!schedule.success || typeof proposal.name !== "string") continue;
    const active = row.status === "active";
    let fires: Date[] = [];
    if (schedule.data.kind === "once") fires = [new Date(schedule.data.at)];
    else if (schedule.data.kind === "cron") {
      const cron = schedule.data;
      // Zones are at most 26 hours apart (UTC-12 to UTC+14), so ±2 routine-local days cover the viewer's whole day.
      fires = [-2, -1, 0, 1, 2].flatMap((offset) => cronFiresOn(cron.expr, shiftDate(input.date, offset), cron.tz));
    } else if (row.next_fire_at) {
      // Step from the first fire at or after the window start (anchor may sit before or after the day).
      const every = schedule.data.everyMs;
      const anchor = new Date(row.next_fire_at).getTime();
      const windowStart = Date.parse(`${input.date}T00:00:00.000Z`) - 14 * 3_600_000;
      const windowEnd = windowStart + 52 * 3_600_000; // covers every zone's local day (UTC-12 to UTC+14)
      for (let t = anchor + Math.ceil((windowStart - anchor) / every) * every; t < windowEnd; t += every) fires.push(new Date(t));
    }
    const today = fires.filter((at) => dayOf(at) === input.date);
    const name = proposal.name.slice(0, 120);
    if (today.length > MAX_BLOCKS_PER_ROUTINE) {
      frequent.push({ rabbitId: row.bot_id, routineId: row.routine_id, name, fires: today.length, active });
      continue;
    }
    for (const at of today) blocks.push({ rabbitId: row.bot_id, routineId: row.routine_id, name, at: at.toISOString(), active });
  }
  return { blocks: blocks.sort((a, b) => a.at.localeCompare(b.at)), frequent };
}
