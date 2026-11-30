import { describe, expect, it } from 'vitest';
import {
  loadCustomerVpsCloudInitTemplate,
  redactCloudInitSecrets,
  renderCloudInitTemplate,
} from '../../../packages/platform/src/customer-vps-cloud-init.js';
import { loadCustomerVpsConfig } from '../../../packages/platform/src/customer-vps-config.js';
import { DEFAULT_CLOUD_INIT_TEMPLATE, buildHostConfig } from '../../../packages/platform/src/customer-vps-host-config.js';
import { buildFactoryMachineSecrets } from '../../../packages/platform/src/factory/isolation.js';
import { SUPPORT_PUBLIC_KEY_FIXTURE } from '../support-public-key-fixture.js';

const config = loadCustomerVpsConfig({
  MATRIX_SUPPORT_SSH_PUBLIC_KEY: SUPPORT_PUBLIC_KEY_FIXTURE,
  PLATFORM_PORT: '9000',
  PLATFORM_SECRET: 'platform-secret',
  HETZNER_API_TOKEN: 'token',
  S3_ACCESS_KEY_ID: 'r2-access-key',
  S3_SECRET_ACCESS_KEY: 'r2-secret-key',
  S3_ENDPOINT: 'https://r2.example',
  R2_BUCKET: 'matrixos-sync',
});
const bundleRef = {
  imageVersion: 'v2026.11.30-factory',
  hostBundleUrl: 'https://app.matrix-os.com/system-bundles/v2026.11.30-factory/matrix-host-bundle.tar.gz',
};
const machineId = '00000000-0000-4000-8000-000000002730';

function hostConfig(runtimeSlot: string, provisioningClass: 'customer' | 'factory') {
  return buildHostConfig(
    config,
    { clerkUserId: 'user_owner', handle: 'alice', runtimeSlot, developerTools: [], provisioningClass },
    machineId, 'r'.repeat(64), '2026-11-30T01:00:00.000Z', 'p'.repeat(48), bundleRef as never,
  );
}

const lines = (rendered: string) => rendered.split('\n').map((line) => line.trim()).filter(Boolean);

describe('factory host environment in the cloud-init templates', () => {
  it.each([
    ['the built-in template', async () => DEFAULT_CLOUD_INIT_TEMPLATE],
    ['the production template', () => loadCustomerVpsCloudInitTemplate()],
  ])('gives an employee computer its class marker and relay secret from %s', async (_label, load) => {
    const rendered = lines(renderCloudInitTemplate(await load(), hostConfig('emp-1', 'factory')));
    const { relaySecret } = buildFactoryMachineSecrets({ handle: 'alice', machineId, runtimeSlot: 'emp-1' }, 'platform-secret', 1);
    expect(rendered).toContain('MATRIX_PROVISIONING_CLASS=factory');
    expect(rendered).toContain(`MATRIX_FACTORY_RELAY_SECRET=${relaySecret}`);
    expect(rendered.join('\n')).not.toMatch(/\{\{[a-zA-Z0-9_]+\}\}/);
  });

  it('redacts the factory relay secret from rendered user data', async () => {
    const input = hostConfig('emp-1', 'factory');
    const redacted = redactCloudInitSecrets(renderCloudInitTemplate(await loadCustomerVpsCloudInitTemplate(), input), input);
    const { relaySecret } = buildFactoryMachineSecrets({ handle: 'alice', machineId, runtimeSlot: 'emp-1' }, 'platform-secret', 1);
    expect(redacted).not.toContain(relaySecret);
  });

  it('renders the production template without the placeholder when host config omits factory lines', async () => {
    const { factoryEnv: _omitted, ...withoutFactory } = hostConfig('primary', 'customer');
    const rendered = renderCloudInitTemplate(await loadCustomerVpsCloudInitTemplate(), withoutFactory);
    expect(rendered).not.toContain('{{factoryEnv}}');
    expect(rendered).not.toContain('MATRIX_FACTORY_RELAY_SECRET');
  });
});
