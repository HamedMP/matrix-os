import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v4';
import { bearerTokenMatches } from './customer-vps-auth.js';
import { logCustomerVpsError } from './customer-vps-errors.js';
import { getUserMachine, type PlatformDB } from './db.js';
import { advanceMachineTlsPin, clearMachineTlsPin } from './database/user-machine-tls.js';
import { buildPlatformSyncVerificationToken, timingSafeTokenEquals } from './platform-token.js';

const SpkiSha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const TlsPinRequestSchema = z.discriminatedUnion('phase', [
  z.object({ phase: z.literal('enroll'), spkiSha256: SpkiSha256Schema }).strict(),
  z.object({ phase: z.literal('stage'), spkiSha256: SpkiSha256Schema }).strict(),
  z.object({ phase: z.literal('promote'), spkiSha256: SpkiSha256Schema }).strict(),
]);

const TlsPinResetSchema = z.object({ reason: z.string().trim().min(1).max(500) }).strict();

/** Malformed JSON reads as undefined, which every schema rejects. */
async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/**
 * A running VPS enrolls or rotates its own TLS key (ENG-694). Only the sync
 * runtime token is accepted: the platform never sends it to a VPS, so it was
 * not exposed on the connection this pin protects. Operators clear a pin with
 * the platform secret.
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
      const request = TlsPinRequestSchema.safeParse(await readJson(c));
      if (!request.success) return c.json({ error: 'Invalid request' }, 400);
      const updated = await advanceMachineTlsPin(deps.db, machine.machineId, machine.runtimeTokenEpoch,
        request.data.phase, request.data.spkiSha256);
      return updated ? c.json({ ok: true }) : c.json({ error: 'Conflict' }, 409);
    } catch (error: unknown) {
      if (error instanceof Error && error.name === 'BodyLimitError') return c.json({ error: 'Request too large' }, 413);
      logCustomerVpsError('/vps/:machineId/tls-pin', error);
      return c.json({ error: 'Request failed' }, 500);
    }
  });
  app.delete('/:machineId/tls-pin', bodyLimit({ maxSize: 4096 }), async (c) => {
    if (!deps.platformSecret) return c.json({ error: 'Not configured' }, 503);
    if (!bearerTokenMatches(c.req.header('authorization'), deps.platformSecret)) return c.json({ error: 'Unauthorized' }, 401);
    try {
      const machineId = z.uuid().safeParse(c.req.param('machineId'));
      const request = TlsPinResetSchema.safeParse(await readJson(c));
      if (!machineId.success || !request.success) return c.json({ error: 'Invalid request' }, 400);
      if (!await clearMachineTlsPin(deps.db, machineId.data)) return c.json({ error: 'Not found' }, 404);
      // JSON encoding keeps an operator-supplied reason on one line.
      console.info(`[customer-vps-tls] audit ${JSON.stringify({ action: 'tls_pin_reset', machineId: machineId.data, reason: request.data.reason })}`);
      return c.json({ ok: true });
    } catch (error: unknown) {
      if (error instanceof Error && error.name === 'BodyLimitError') return c.json({ error: 'Request too large' }, 413);
      logCustomerVpsError('/vps/:machineId/tls-pin', error);
      return c.json({ error: 'Request failed' }, 500);
    }
  });
  return app;
}
