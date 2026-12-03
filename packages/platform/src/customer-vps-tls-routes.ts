import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v4';
import { logCustomerVpsError } from './customer-vps-errors.js';
import { getUserMachine, type PlatformDB } from './db.js';
import { advanceMachineTlsPin } from './database/user-machine-tls.js';
import { buildPlatformSyncVerificationToken, timingSafeTokenEquals } from './platform-token.js';

const SpkiSha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const TlsPinRequestSchema = z.discriminatedUnion('phase', [
  z.object({ phase: z.literal('enroll'), spkiSha256: SpkiSha256Schema }).strict(),
  z.object({ phase: z.literal('stage'), spkiSha256: SpkiSha256Schema }).strict(),
  z.object({ phase: z.literal('promote'), spkiSha256: SpkiSha256Schema }).strict(),
]);

/**
 * A running VPS enrolls or rotates its own TLS key (ENG-694). Only the sync
 * runtime token is accepted: the platform never sends it to a VPS, so it was
 * not exposed on the connection this pin protects.
 */
export function createCustomerVpsTlsRoutes(deps: { db: PlatformDB; platformSecret: string }): Hono {
  const app = new Hono();
  app.put('/:machineId/tls-pin', bodyLimit({ maxSize: 4096 }), async (c) => {
    if (!deps.platformSecret) return c.json({ error: 'Not configured' }, 503);
    const machineId = z.uuid().safeParse(c.req.param('machineId'));
    if (!machineId.success) return c.json({ error: 'Invalid request' }, 400);
    try {
      const machine = await getUserMachine(deps.db, machineId.data);
      const authorization = c.req.header('authorization');
      const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
      if (!machine || machine.deletedAt || machine.status !== 'running' || !timingSafeTokenEquals(token,
        buildPlatformSyncVerificationToken(machine, deps.platformSecret, machine.runtimeTokenEpoch))) {
        return c.json({ error: 'Unauthorized' }, 401);
      }
      let body: unknown;
      try {
        body = await c.req.json();
      } catch (error: unknown) {
        if (error instanceof SyntaxError) return c.json({ error: 'Invalid request' }, 400);
        throw error;
      }
      const request = TlsPinRequestSchema.safeParse(body);
      if (!request.success) return c.json({ error: 'Invalid request' }, 400);
      const updated = await advanceMachineTlsPin(deps.db, machine.machineId, machine.runtimeTokenEpoch,
        request.data.phase, request.data.spkiSha256);
      return updated ? c.json({ ok: true }) : c.json({ error: 'Conflict' }, 409);
    } catch (error: unknown) {
      logCustomerVpsError('/vps/:machineId/tls-pin', error);
      return c.json({ error: 'Request failed' }, 500);
    }
  });
  return app;
}
