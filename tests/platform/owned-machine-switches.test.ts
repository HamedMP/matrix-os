import { describe, expect, it, vi } from 'vitest';
import type { ServerFeatureFlags } from '../../packages/platform/src/feature-flags/server-flags.js';
import { createOwnedEnrollmentSwitch } from '../../packages/platform/src/owned-machines/switches.js';

function flags(configured: boolean, value: boolean | undefined) {
  const evaluate = vi.fn(async () => value);
  const client: ServerFeatureFlags = { configured, evaluate, onFlagChange: () => () => undefined, shutdown: async () => undefined };
  return { client, evaluate };
}

describe('owned machine enrollment switch (spec 2707)', () => {
  it('keeps the env-enabled behavior when no flag key is configured', async () => {
    const { client, evaluate } = flags(false, undefined);
    expect(await createOwnedEnrollmentSwitch(client)('user_1')).toBe(true);
    expect(await createOwnedEnrollmentSwitch(undefined)('user_1')).toBe(true);
    expect(evaluate).not.toHaveBeenCalled();
  });

  it('follows the owned-machines-enrollment flag for the subject', async () => {
    const on = flags(true, true);
    expect(await createOwnedEnrollmentSwitch(on.client)('user_1')).toBe(true);
    expect(on.evaluate).toHaveBeenCalledWith('owned-machines-enrollment', { distinctId: 'user_1' });
    expect(await createOwnedEnrollmentSwitch(flags(true, false).client)('user_1')).toBe(false);
  });

  // Hamed, 2026-12-04 (D11): anyone may connect a server; the flag only pauses new connections.
  it('keeps new connections open on a cold start or a missing flag', async () => {
    expect(await createOwnedEnrollmentSwitch(flags(true, undefined).client)('user_1')).toBe(true);
  });
});
