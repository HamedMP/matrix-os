import { afterEach, describe, expect, it, vi } from 'vitest';
import { MATRIX_TELEMETRY_EVENTS } from '@matrix-os/observability';
import { createApp } from '../../../packages/platform/src/main.js';
import { destroyTestPlatformDb, growthDb } from './growth-test-db.js';

const { captureEvent } = vi.hoisted(() => ({ captureEvent: vi.fn().mockResolvedValue(true) }));
vi.mock('@matrix-os/observability', async (importOriginal) => ({
  ...await importOriginal<typeof import('@matrix-os/observability')>(),
  installPostHogHonoErrorTracking: () => ({ enabled: true, captureEvent, shutdown: vi.fn() }),
}));

describe('platform growth analytics', () => {
  afterEach(() => {
    captureEvent.mockClear();
    vi.unstubAllGlobals();
  });

  it('sets only the internal classification on the existing growth identity', async () => {
    const db = await growthDb();
    const env = {
      CLERK_SECRET_KEY: 'test-secret',
      MATRIX_INTERNAL_CLERK_IDS: ' user_internal , user_other ',
      MATRIX_INTERNAL_EMAIL_DOMAINS: ' EXAMPLE.NET, second.example ',
    };
    const emails = {
      user_staff: ['staff@Example.Net', 'verified'],
      user_external: ['person@otherexample.net', 'verified'],
      user_unverified: ['person@example.net', 'unverified'],
    };
    const fetchClerk = vi.fn(async (url: string) => {
      const owner = url.split('/').at(-1) as keyof typeof emails;
      const [email, status] = emails[owner];
      return Response.json({
        primary_email_address_id: 'email_primary',
        email_addresses: [{ id: 'email_primary', email_address: email, verification: { status } }],
      });
    });
    vi.stubGlobal('fetch', fetchClerk);
    try {
      const app = createApp({ db, orchestrator: {} as never, env });
      const properties = { region: 'eu-de' };
      for (const [owner, internal] of [
        ['user_internal', true], ['user_staff', true], ['user_external', false], ['user_unverified', false],
      ] as const) {
        app.capturePlatformEvent(MATRIX_TELEMETRY_EVENTS.GROWTH_WAITLIST_JOINED, properties, { distinctId: owner });
        await vi.waitFor(() => expect(captureEvent).toHaveBeenCalledWith(
          MATRIX_TELEMETRY_EVENTS.GROWTH_WAITLIST_JOINED,
          { distinctId: owner, properties, set: { matrix_internal: internal } },
        ));
      }
      app.capturePlatformEvent(MATRIX_TELEMETRY_EVENTS.CLI_COMMAND_RUN, properties, { distinctId: 'user_internal' });
      await vi.waitFor(() => expect(captureEvent).toHaveBeenLastCalledWith(MATRIX_TELEMETRY_EVENTS.CLI_COMMAND_RUN,
        { distinctId: 'user_internal', properties }));
      expect(fetchClerk).toHaveBeenCalledTimes(3);
    } finally {
      await destroyTestPlatformDb(db);
    }
  });
});
