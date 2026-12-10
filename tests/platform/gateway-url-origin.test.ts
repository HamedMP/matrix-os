import { afterEach, describe, expect, it } from 'vitest';
import { getGatewayUrlForHandle } from '../../packages/platform/src/main.js';

// Live preview test (2026-12-05): `matrix login` against preview.matrix-os.com was
// handed https://app.matrix-os.com as its gateway, so every later call failed.
describe('gateway URL handed to CLI logins', () => {
  const saved = { template: process.env.GATEWAY_URL_TEMPLATE, app: process.env.MATRIX_APP_ORIGIN };
  afterEach(() => {
    if (saved.template === undefined) delete process.env.GATEWAY_URL_TEMPLATE; else process.env.GATEWAY_URL_TEMPLATE = saved.template;
    if (saved.app === undefined) delete process.env.MATRIX_APP_ORIGIN; else process.env.MATRIX_APP_ORIGIN = saved.app;
  });

  it('is the platform\'s own app origin, so a preview platform never points logins at production', () => {
    delete process.env.GATEWAY_URL_TEMPLATE;
    process.env.MATRIX_APP_ORIGIN = 'https://preview.matrix-os.com';
    expect(getGatewayUrlForHandle('alice')).toBe('https://preview.matrix-os.com');
    delete process.env.MATRIX_APP_ORIGIN;
    expect(getGatewayUrlForHandle('alice')).toBe('https://app.matrix-os.com');
  });

  it('still honors an explicit template', () => {
    process.env.GATEWAY_URL_TEMPLATE = 'http://matrixos-{handle}:4000';
    process.env.MATRIX_APP_ORIGIN = 'https://preview.matrix-os.com';
    expect(getGatewayUrlForHandle('alice')).toBe('http://matrixos-alice:4000');
  });
});
