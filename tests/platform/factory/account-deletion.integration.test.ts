import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import { eraseOwnerPlatformData } from '../../../packages/platform/src/account-deletion/cleanup-data.js';
import { insertFactoryComputerRequest, insertFactoryComputerSettings } from '../../../packages/platform/src/factory/database.js';
import { createTestPlatformDb } from '../native-platform-db-test-helper.js';

const owner = 'user_factory_owner';
const other = 'user_factory_neighbor';
const now = '2026-11-30T10:00:00.000Z';

describe('account deletion erases factory hire records', () => {
  it('removes the owner\'s hire requests and computer settings and keeps other owners\' rows', async () => {
    const { db } = await createTestPlatformDb();
    try {
      await sql`INSERT INTO user_machines(machine_id,clerk_user_id,handle,runtime_slot,status,deleted_at,provisioned_at,provisioning_class) VALUES
        ('owner_employee',${owner},'owner_handle','emp-1','deleted',${now},${now},'factory'),
        ('neighbor_employee',${other},'neighbor_handle','emp-1','running',NULL,${now},'factory')`.execute(db.executor);
      for (const [clerkUserId, machineId] of [[owner, 'owner_employee'], [other, 'neighbor_employee']] as const) {
        await insertFactoryComputerRequest(db, {
          clerkUserId, clientRequestId: `request-${machineId}`, machineId, runtimeSlot: 'emp-1', employeeName: 'Ada', now,
        });
        await insertFactoryComputerSettings(db, { machineId, accessSource: 'own_login', now });
      }

      await eraseOwnerPlatformData(db, owner);

      const requests = await sql<{ clerk_user_id: string }>`SELECT clerk_user_id FROM factory_computer_requests`.execute(db.executor);
      expect(requests.rows).toEqual([{ clerk_user_id: other }]);
      const settings = await sql<{ machine_id: string }>`SELECT machine_id FROM factory_computer_settings`.execute(db.executor);
      expect(settings.rows).toEqual([{ machine_id: 'neighbor_employee' }]);
    } finally { await db.destroy(); }
  }, 30_000);
});
