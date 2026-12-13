import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v4';
import type { PlatformDB } from '../db.js';
import {
  dismissGuardianMessage,
  getActivePreVpsMessage,
  getGuardianState,
  setGuardianMuted,
} from '../database/onboarding-guardian.js';
import { errorCodeOf, errorNameOf, logEvent } from '../structured-log.js';

const GUARDIAN_ROUTE_BODY_LIMIT = 1024;

const GuardianMessageIdSchema = z.string().regex(/^gmsg_[a-f0-9]{32}$/);
const GuardianMuteBodySchema = z.object({ muted: z.boolean() }).strict();

/** The pre-VPS help card as `/api/journey` carries it to the onboarding screen. */
export interface JourneyGuardianMessage {
  id: string;
  text: string;
  createdAt: string;
  dismissible: true;
}

/**
 * The caller's active pre-VPS message, or undefined when there is none or the
 * user muted tips. Never throws: a failed lookup must not fail the journey.
 */
export async function loadJourneyGuardianMessage(
  db: PlatformDB,
  clerkUserId: string,
  now: Date,
): Promise<JourneyGuardianMessage | undefined> {
  try {
    const state = await getGuardianState(db, clerkUserId);
    if (!state || state.muted) return undefined;
    const message = await getActivePreVpsMessage(db, clerkUserId, now);
    if (!message) return undefined;
    return { id: message.id, text: message.text, createdAt: message.createdAt, dismissible: true };
  } catch (err: unknown) {
    logEvent('ERROR', 'journey.guardian_message_lookup_failed', { clerkUserId, errorName: errorNameOf(err) });
    return undefined;
  }
}

export interface GuardianJourneyMessageRoutesOptions {
  db: PlatformDB;
  resolveUserId: (c: Context) => Promise<string | null>;
  applyNoStore: (c: Context) => void;
  now: () => Date;
}

/**
 * Dismiss and mute for the pre-VPS help card. Mute here changes only the
 * platform state; carrying it to the user's VPS mirror is a separate step.
 */
export function createGuardianJourneyMessageRoutes(options: GuardianJourneyMessageRoutesOptions): Hono {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: GUARDIAN_ROUTE_BODY_LIMIT });

  app.post('/api/journey/guardian-message/:id/dismiss', limit, async (c) => {
    options.applyNoStore(c);
    const clerkUserId = await options.resolveUserId(c);
    if (!clerkUserId) return c.json({ error: 'Unauthorized' }, 401);
    const id = GuardianMessageIdSchema.safeParse(c.req.param('id'));
    if (!id.success) return c.json({ error: 'Invalid request' }, 400);
    // The body is ignored, but read it so bodyLimit applies to it.
    await c.req.text();
    try {
      const dismissed = await dismissGuardianMessage(options.db, clerkUserId, id.data, options.now());
      // Missing, foreign and already-dismissed messages look the same.
      if (!dismissed) return c.json({ error: 'Not found' }, 404);
      return c.body(null, 204);
    } catch (err: unknown) {
      logEvent('ERROR', 'journey.guardian_dismiss_failed', {
        clerkUserId, errorName: errorNameOf(err), errorCode: errorCodeOf(err),
      });
      return c.json({ error: 'guardian_unavailable' }, 503);
    }
  });

  app.post('/api/journey/guardian-mute', limit, async (c) => {
    options.applyNoStore(c);
    const clerkUserId = await options.resolveUserId(c);
    if (!clerkUserId) return c.json({ error: 'Unauthorized' }, 401);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch (err: unknown) {
      if (!(err instanceof SyntaxError)) throw err;
      return c.json({ error: 'Invalid request' }, 400);
    }
    const parsed = GuardianMuteBodySchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'Invalid request' }, 400);
    try {
      // A user the Guardian does not track gets the same 204 (no-op).
      await setGuardianMuted(options.db, clerkUserId, parsed.data.muted);
      return c.body(null, 204);
    } catch (err: unknown) {
      logEvent('ERROR', 'journey.guardian_mute_failed', {
        clerkUserId, errorName: errorNameOf(err), errorCode: errorCodeOf(err),
      });
      return c.json({ error: 'guardian_unavailable' }, 503);
    }
  });

  return app;
}
