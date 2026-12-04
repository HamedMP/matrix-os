import { describe, expect, it } from 'vitest';
import {
  fleetPermissions,
  fleetRoleAtLeast,
  formatFleetAppContextHeader,
  parseFleetAppContextHeader,
} from '../../packages/contracts/src/fleet-admin.js';

/**
 * Spec 2731 §3 and §8.1 (ENG-623). Faults detected: a lower role gaining a
 * higher role's permission, and a malformed or oversized app-context header
 * being accepted.
 */
describe('fleet admin contract', () => {
  it('derives hierarchical permissions from a role', () => {
    expect(fleetPermissions('viewer')).toEqual(['fleet:read']);
    expect(fleetPermissions('operator')).toEqual(['fleet:read', 'fleet:pii', 'fleet:lifecycle']);
    expect(fleetPermissions('billing')).toContain('fleet:billing');
    expect(fleetPermissions('billing')).not.toContain('fleet:destroy');
    expect(fleetPermissions('owner')).toEqual(expect.arrayContaining(['fleet:grants', 'fleet:destroy', 'fleet:audit_all', 'fleet:billing']));
    expect(fleetRoleAtLeast('operator', 'billing')).toBe(false);
    expect(fleetRoleAtLeast('owner', 'billing')).toBe(true);
  });

  it('round-trips valid app contexts and refuses anything else', () => {
    const contexts = [
      { kind: 'shared', scopeId: '11111111-1111-4111-8111-111111111111', launchId: '22222222-2222-4222-8222-222222222222' },
      { kind: 'owner', appId: 'matrix-fleet-admin', buildId: 'a'.repeat(64) },
      { kind: 'platform_page' },
    ] as const;
    for (const context of contexts) expect(parseFleetAppContextHeader(formatFleetAppContextHeader(context))).toEqual(context);
    for (const bad of [undefined, '', 'owner', 'owner;APP;' + 'a'.repeat(64), 'owner;app;short', 'shared;x;y',
      'platform_page;extra', 'operator', `owner;app;${'a'.repeat(64)};x`, 'x'.repeat(300)]) {
      expect(parseFleetAppContextHeader(bad)).toBeNull();
    }
  });
});
