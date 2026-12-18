import { EventEmitter } from 'node:events';
import type { Socket } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { DESKTOP_LINK_ADMISSION_HEADER } from '@matrix-os/contracts/desktop-link';
import { buildDesktopLinkAdmissionProof, createDesktopLinkAdmission } from '../../packages/platform/src/desktop-link-admission.js';
import { buildPlatformWebSocketUpgradeHeaders } from '../../packages/platform/src/session-routing-websocket.js';
import { PLATFORM_FEATURE_FLAGS, type ServerFeatureFlags } from '../../packages/platform/src/feature-flags/server-flags.js';

function socket() {
  return Object.assign(new EventEmitter(), { destroyed: false, destroy: vi.fn() });
}

describe('Desktop Link Platform admission', () => {
  it('requires an enabled rollout for the authenticated owner and evicts when it changes', async () => {
    let update: (() => void) | undefined;
    let state: boolean | undefined;
    const flags: ServerFeatureFlags = {
      configured: true,
      evaluate: vi.fn(async () => state),
      onFlagChange: (_flag, listener) => { update = listener; return () => { update = undefined; }; },
      shutdown: async () => {},
    };
    const controller = createDesktopLinkAdmission(flags);
    const link = socket();
    expect(await createDesktopLinkAdmission(undefined).allow(link as unknown as Socket, 'owner_mac')).toBe(false);
    expect(await controller.allow(socket() as unknown as Socket, 'owner_mac')).toBe(false);
    state = true;
    expect(await controller.allow(link as unknown as Socket, 'owner_mac')).toBe(true);
    expect(flags.evaluate).toHaveBeenCalledWith(PLATFORM_FEATURE_FLAGS.desktopLink, { distinctId: 'owner_mac' });
    state = false;
    update?.();
    await expect.poll(() => link.destroy.mock.calls.length).toBe(1);
    link.emit('close');
    controller.shutdown();
    expect(update).toBeUndefined();
  });

  it('rejects pending and new admission after shutdown and unsubscribes once', async () => {
    const verdict = Promise.withResolvers<boolean>();
    const unsubscribe = vi.fn();
    const evaluate = vi.fn(() => verdict.promise);
    const controller = createDesktopLinkAdmission({
      configured: true,
      evaluate,
      onFlagChange: () => unsubscribe,
      shutdown: async () => undefined,
    });
    const tracked = socket();
    const pending = controller.allow(tracked as unknown as Socket, 'owner_mac');
    controller.shutdown();
    controller.shutdown();
    verdict.resolve(true);

    await expect(pending).resolves.toBe(false);
    await expect(controller.allow(socket() as unknown as Socket, 'owner_mac')).resolves.toBe(false);
    expect(evaluate).toHaveBeenCalledOnce();
    expect(tracked.destroy).toHaveBeenCalledOnce();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('drops caller admission headers and forwards only the Platform assertion', () => {
    const proof = buildDesktopLinkAdmissionProof({
      machine: {
        clerkUserId: 'owner_mac', machineId: '6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5b',
        handle: 'owner-mac', runtimeSlot: 'primary', substrate: 'vps', runtimeTokenEpoch: 1,
      },
      expiresAt: 1_800_000_000_000, platformSecret: 'unit-test-platform',
    });
    const input = {
      incomingHeaders: { [DESKTOP_LINK_ADMISSION_HEADER]: 'caller-controlled' },
      externalHost: 'app.matrix-os.com', handle: 'owner-mac', userId: 'owner_mac',
      platformSecret: 'unit-test-platform', includePlatformProof: true, isCodeDomain: false,
    };
    expect(buildPlatformWebSocketUpgradeHeaders(input)).not.toContain(DESKTOP_LINK_ADMISSION_HEADER);
    const headers = buildPlatformWebSocketUpgradeHeaders({ ...input, desktopLinkAdmission: proof });
    expect(headers).not.toContain('caller-controlled');
    expect(headers.split('\r\n').filter(line => line.startsWith(DESKTOP_LINK_ADMISSION_HEADER)))
      .toEqual([`${DESKTOP_LINK_ADMISSION_HEADER}: ${proof}`]);
  });
});
