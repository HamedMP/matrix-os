import { expect, it } from 'vitest';
import { loadCustomerVpsCloudInitTemplate, redactCloudInitSecrets, renderCloudInitTemplate } from '../../../packages/platform/src/customer-vps-cloud-init.js';
import { buildHostConfig } from '../../../packages/platform/src/customer-vps-host-config.js';
import { buildFactoryMachineSecrets } from '../../../packages/platform/src/factory/isolation.js';
import { createTestConfig } from '../customer-vps-service-test-helper.js';
it('gives an employee computer its factory host env from the production template, redacted in logs', async () => {
  const identity = { clerkUserId: 'user_owner', handle: 'alice', runtimeSlot: 'emp-1', machineId: '00000000-0000-4000-8000-000000002730' };
  const input = buildHostConfig(createTestConfig(), { ...identity, provisioningClass: 'factory' }, identity.machineId, 'r'.repeat(64),
    '2099-01-01T00:00:00.000Z', 'p'.repeat(48), { imageVersion: 'v1', hostBundleUrl: 'https://bundles.example/b.tar.gz' } as never);
  const rendered = renderCloudInitTemplate(await loadCustomerVpsCloudInitTemplate(), input), { relaySecret } = buildFactoryMachineSecrets(identity, 'platform-secret', 1);
  expect(['MATRIX_PROVISIONING_CLASS=factory', `MATRIX_FACTORY_RELAY_SECRET=${relaySecret}`].map((line) => rendered.includes(line))).toEqual([true, true]);
  expect(redactCloudInitSecrets(rendered, input)).not.toContain(relaySecret);
});
