import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v4';
import { errorNameOf, logEvent } from '../structured-log.js';
import { processAppStoreNotification, type AppStoreNotificationContext } from './notifications.js';
import { AppStorePurchaseError } from './verifier.js';

const NOTIFICATION_BODY_LIMIT = 64 * 1024;
const NotificationRequestSchema = z.object({ signedPayload: z.string().min(1).max(NOTIFICATION_BODY_LIMIT) });

/**
 * `POST /billing/webhooks/app-store`: Apple's server notifications. No auth
 * header; the signed payload is the credential. 200 once applied or recorded,
 * 400 for a payload Apple did not sign for this app, 503 when Apple or
 * Postgres cannot answer, so Apple delivers it again. Not gated by the
 * purchase flag: renewals and refunds of money already taken keep working.
 */
export function registerAppStoreNotificationRoute(app: Hono, ctx: AppStoreNotificationContext): void {
  app.post('/webhooks/app-store', bodyLimit({ maxSize: NOTIFICATION_BODY_LIMIT }), async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch (err: unknown) {
      if (err instanceof SyntaxError) return c.json({ error: 'Invalid request' }, 400);
      throw err;
    }
    const parsed = NotificationRequestSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: 'Invalid request' }, 400);
    try {
      const result = await processAppStoreNotification(ctx, parsed.data.signedPayload);
      logEvent('INFO', 'app_store.notification_processed', { outcome: result });
      return c.json({ ok: true }, 200);
    } catch (err: unknown) {
      if (err instanceof AppStorePurchaseError && err.code === 'invalid_purchase') return c.json({ error: 'Invalid request' }, 400);
      logEvent('ERROR', 'app_store.notification_failed', { errorName: errorNameOf(err) });
      return c.json({ error: 'Unavailable' }, 503);
    }
  });
}
