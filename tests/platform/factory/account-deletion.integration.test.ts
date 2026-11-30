import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { eraseOwnerPlatformData } from '../../../packages/platform/src/account-deletion/cleanup-data.js';
import { insertFactoryComputerRequest, insertFactoryComputerSettings } from '../../../packages/platform/src/factory/database.js';
import { createTestPlatformDb } from '../native-platform-db-test-helper.js';
it('erases only the deleted owner\'s factory hire requests and computer settings', async () => {
  const { db } = await createTestPlatformDb(), now = '2026-11-30T10:00:00.000Z';
  try {
    await sql`INSERT INTO user_machines(machine_id,clerk_user_id,handle,runtime_slot,status,deleted_at,provisioned_at,provisioning_class) VALUES
      ('owner_emp','user_owner','owner_h','emp-1','deleted',${now},${now},'factory'),('other_emp','user_other','other_h','emp-1','running',NULL,${now},'factory')`.execute(db.executor);
    for (const [clerkUserId, machineId] of [['user_owner', 'owner_emp'], ['user_other', 'other_emp']] as const) {
      await insertFactoryComputerRequest(db, { clerkUserId, clientRequestId: `request-${machineId}`, machineId, runtimeSlot: 'emp-1', employeeName: 'Ada', now });
      await insertFactoryComputerSettings(db, { machineId, accessSource: 'own_login', now });
    }
    await eraseOwnerPlatformData(db, 'user_owner');
    expect((await sql`SELECT clerk_user_id FROM factory_computer_requests`.execute(db.executor)).rows).toEqual([{ clerk_user_id: 'user_other' }]);
    expect((await sql`SELECT machine_id FROM factory_computer_settings`.execute(db.executor)).rows).toEqual([{ machine_id: 'other_emp' }]);
  } finally { await db.destroy(); }
}, 30_000);
