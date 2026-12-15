import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';

/** A free-plan region (spec 2793 §6 `growth_free_regions`). */
export interface FreeRegion {
  id: string;
  label: string;
  cap: number;
  open: boolean;
  inviteMode: 'fixed' | 'auto';
  invitesPerDay: number;
  revision: number;
  updatedAt: string;
}

function toIso(value: unknown): string {
  return new Date(value as string).toISOString();
}

export function toRegion(row: {
  region_id: string; label: string; cap: number; open: boolean; invite_mode: 'fixed' | 'auto';
  invites_per_day: number; revision: number; updated_at: string;
}): FreeRegion {
  return {
    id: row.region_id, label: row.label, cap: Number(row.cap), open: row.open, inviteMode: row.invite_mode,
    invitesPerDay: Number(row.invites_per_day), revision: Number(row.revision), updatedAt: toIso(row.updated_at),
  };
}

/** Seeds the default region from the current env cap once; an existing row (staff-edited) is kept. */
export async function ensureFreeRegion(db: PlatformDB, input: { id: string; label: string; cap: number }): Promise<void> {
  await db.executor.insertInto('growth_free_regions')
    .values({ region_id: input.id, label: input.label, cap: input.cap })
    .onConflict((oc) => oc.column('region_id').doNothing())
    .execute();
}

export async function getFreeRegion(db: PlatformDB, regionId: string, lockForShare = false): Promise<FreeRegion | null> {
  const query = db.executor.selectFrom('growth_free_regions').selectAll().where('region_id', '=', regionId);
  const row = await (lockForShare ? query.forShare() : query).executeTakeFirst();
  return row ? toRegion(row) : null;
}

export async function listFreeRegions(db: PlatformDB): Promise<FreeRegion[]> {
  const rows = await db.executor.selectFrom('growth_free_regions').selectAll().orderBy('region_id').limit(64).execute();
  return rows.map(toRegion);
}

export type RegionPatch = Partial<Pick<FreeRegion, 'cap' | 'open' | 'inviteMode' | 'invitesPerDay' | 'label'>>;

/** Optimistic concurrency in the write itself (`WHERE revision = :base`); null means stale or missing. */
export async function updateFreeRegion(
  db: PlatformDB,
  input: { id: string; baseRevision: number; patch: RegionPatch; updatedBy: string },
): Promise<FreeRegion | null> {
  const { patch } = input;
  const row = await db.executor.updateTable('growth_free_regions')
    .set({
      ...(patch.cap === undefined ? {} : { cap: patch.cap }),
      ...(patch.open === undefined ? {} : { open: patch.open }),
      ...(patch.inviteMode === undefined ? {} : { invite_mode: patch.inviteMode }),
      ...(patch.invitesPerDay === undefined ? {} : { invites_per_day: patch.invitesPerDay }),
      ...(patch.label === undefined ? {} : { label: patch.label }),
      revision: sql<number>`revision + 1`,
      updated_by: input.updatedBy,
      updated_at: sql<string>`now()`,
    })
    .where('region_id', '=', input.id)
    .where('revision', '=', input.baseRevision)
    .returningAll()
    .executeTakeFirst();
  return row ? toRegion(row) : null;
}
