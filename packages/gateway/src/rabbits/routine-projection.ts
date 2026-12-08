import { sql, type Kysely } from "kysely";
import { BotRoutineScheduleSchema } from "@matrix-os/contracts/bots";
import { cronFiresOn, localDate, type RabbitRoutineBlock } from "@matrix-os/contracts/rabbits";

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
export async function projectRoutineDay(db: Kysely<unknown>, input: { ownerId: string; rabbitIds: ReadonlySet<string>; date: string; tz: string }): Promise<RabbitRoutineBlock[]> {
  if (input.rabbitIds.size === 0) return [];
  const ids = sql.join([...input.rabbitIds].map((id) => sql`${id}`));
  const rows = await sql<RoutineRow>`SELECT routine_id, bot_id, proposal, status, next_fire_at FROM bot_routines
    WHERE owner_id = ${input.ownerId} AND bot_id IN (${ids}) ORDER BY routine_id LIMIT ${MAX_ROUTINES}`.execute(db);
  const blocks: RabbitRoutineBlock[] = [];
  for (const row of rows.rows) {
    const proposal = row.proposal && typeof row.proposal === "object" ? row.proposal as { name?: unknown; schedule?: unknown } : {};
    const schedule = BotRoutineScheduleSchema.safeParse(proposal.schedule);
    if (!schedule.success || typeof proposal.name !== "string") continue;
    const active = row.status === "active";
    let fires: Date[] = [];
    if (schedule.data.kind === "once") fires = [new Date(schedule.data.at)];
    else if (schedule.data.kind === "cron") {
      const cron = schedule.data;
      fires = [-1, 0, 1].flatMap((offset) => cronFiresOn(cron.expr, shiftDate(input.date, offset), cron.tz));
    } else if (row.next_fire_at) {
      const every = schedule.data.everyMs;
      const anchor = new Date(row.next_fire_at).getTime();
      const dayStart = Date.parse(`${input.date}T00:00:00.000Z`) - 14 * 3_600_000;
      let t = anchor - Math.ceil((anchor - dayStart) / every) * every;
      for (let count = 0; t < dayStart + 52 * 3_600_000 && count < 2 * MAX_BLOCKS_PER_ROUTINE; t += every, count += 1) fires.push(new Date(t));
    }
    const today = fires.filter((at) => localDate(at, input.tz) === input.date).slice(0, MAX_BLOCKS_PER_ROUTINE);
    for (const at of today) blocks.push({ rabbitId: row.bot_id, routineId: row.routine_id, name: proposal.name.slice(0, 120), at: at.toISOString(), active });
  }
  return blocks.sort((a, b) => a.at.localeCompare(b.at));
}
