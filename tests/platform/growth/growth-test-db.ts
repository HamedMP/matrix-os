import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { ensureFreeRegion } from '../../../packages/platform/src/growth/regions-repository.js';
import { buildFreeEntitlement } from '../../../packages/platform/src/free-tier/free-entitlement.js';
import { writeFreeEntitlement } from '../../../packages/platform/src/free-tier/former-paid-owner.js';

export const REGION = { id: 'eu-de', label: 'Europe' };

/** A migrated PGlite platform database with the default region seeded. */
export async function growthDb(cap = 10): Promise<PlatformDB> {
  const { db } = await createTestPlatformDb();
  await ensureFreeRegion(db, { ...REGION, cap });
  return db;
}

export { destroyTestPlatformDb };

/** Admits `count` free owners the way free admission does (a fresh free entitlement). */
export async function admitFreeOwners(db: PlatformDB, count: number, at: Date): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await writeFreeEntitlement(db, buildFreeEntitlement(`user_free${index}`, at));
  }
}
