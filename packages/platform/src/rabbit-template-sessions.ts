import { createHash, createHmac } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parseChatExpectedTargetHeader } from '@matrix-os/contracts';
import {
  RABBIT_TEMPLATE_SESSION_HEADER, RABBIT_TEMPLATE_SESSION_MAX_PROOF, RABBIT_TEMPLATE_SESSION_TTL_MS,
  RabbitTemplateSessionTupleSchema, RabbitTemplateSessionVerifyResponseSchema, isRabbitTemplateSessionPath,
  type RabbitTemplateSessionTuple,
} from '@matrix-os/contracts/rabbits';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { type PlatformDB, type UserMachineRecord } from './db.js';
import { timingSafeTokenEquals } from './platform-token.js';
import type { AppDomainIdentity } from './session-routing-identity.js';
import { authenticateStoreMachine } from './store/machine-auth.js';
import { isTrustedNativeDeviceClient } from './sync-jwt.js';

const PROOF_PURPOSE = 'matrix-rabbit-template-session:v1\0';
// Match the maximum import document accepted by the gateway. Hash the existing proxy Blob.
const MAX_TRANSFER_BYTES = 64 * 1024;

function signature(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(PROOF_PURPOSE).update(payload).digest('hex');
}

type TargetMachine = Pick<UserMachineRecord, 'handle' | 'machineId' | 'runtimeSlot' | 'clerkUserId'>;

function positiveSessionExpiry(identity: AppDomainIdentity, machine: TargetMachine): number | undefined {
  if (identity.source !== 'auth' || identity.userId !== machine.clerkUserId) return undefined;
  if (identity.sessionProvenance === 'clerk-browser') return identity.verifiedHumanBrowserExpiresAt;
  if (identity.sessionProvenance === 'clerk-device' && identity.handle === machine.handle
    && identity.runtimeSlot === machine.runtimeSlot && isTrustedNativeDeviceClient(identity.verifiedHumanDevice?.client)) {
    return identity.verifiedHumanDevice?.expiresAt;
  }
  return undefined;
}

/** The expected target is an assertion to compare, never a credential or a routing selector. */
export function matchesRabbitTemplateBrowserTarget(header: string, identity: AppDomainIdentity, machine: TargetMachine): boolean {
  const expected = parseChatExpectedTargetHeader(header);
  if (expected.status !== 'present' || identity.sessionProvenance !== 'clerk-browser'
    || (positiveSessionExpiry(identity, machine) ?? 0) <= Date.now() / 1000) return false;
  return expected.target.ownerId === machine.clerkUserId && expected.target.machineId === machine.machineId
    && expected.target.runtimeSlot === machine.runtimeSlot;
}

/** Attach a proof only after the session router authorized the selected runtime. */
export async function attachRabbitTemplateSessionProof(headers: Headers, input: {
  method: string;
  upstream: string;
  body: Blob | undefined;
  identity: AppDomainIdentity;
  machine: TargetMachine;
  platformSecret: string;
  now?: () => number;
}): Promise<void> {
  headers.delete(RABBIT_TEMPLATE_SESSION_HEADER);
  const { pathname: path, search: query } = new URL(input.upstream);
  if (!isRabbitTemplateSessionPath(input.method, path) || input.platformSecret.length < 32
    || (input.body?.size ?? 0) > MAX_TRANSFER_BYTES) return;
  const clock = input.now ?? Date.now;
  const now = clock();
  const expirySeconds = positiveSessionExpiry(input.identity, input.machine);
  if (expirySeconds === undefined || !Number.isSafeInteger(expirySeconds)) return;
  const expiresAt = Math.min(now + RABBIT_TEMPLATE_SESSION_TTL_MS, expirySeconds * 1000,
    (input.identity.sessionExpiresAt ?? Infinity) * 1000);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return;

  const digest = createHash('sha256');
  if (input.method === 'POST' && input.body) digest.update(new Uint8Array(await input.body.arrayBuffer()));
  const proof = RabbitTemplateSessionVerifyResponseSchema.safeParse({ verified: {
    ownerId: input.machine.clerkUserId, machineId: input.machine.machineId, runtimeSlot: input.machine.runtimeSlot,
    method: input.method, path, query, bodySha256: digest.digest('hex'), expiresAt,
  } });
  if (!proof.success || expiresAt <= clock()) return;
  const payload = Buffer.from(JSON.stringify(proof.data.verified)).toString('base64url');
  headers.set(RABBIT_TEMPLATE_SESSION_HEADER, `${payload}.${signature(payload, input.platformSecret)}`);
}

function verifyProof(header: string | undefined, expected: RabbitTemplateSessionTuple, secret: string, now: number) {
  if (!header || header.length > RABBIT_TEMPLATE_SESSION_MAX_PROOF) return null;
  const parts = /^([A-Za-z0-9_-]+)\.([a-f0-9]{64})$/.exec(header);
  if (!parts || !timingSafeTokenEquals(parts[2], signature(parts[1]!, secret))) return null;
  const parsed = RabbitTemplateSessionVerifyResponseSchema.safeParse({
    verified: JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')),
  });
  if (!parsed.success) return null;
  const { expiresAt, ...tuple } = parsed.data.verified;
  if (expiresAt <= now || expiresAt > now + RABBIT_TEMPLATE_SESSION_TTL_MS || !isDeepStrictEqual(tuple, expected)) return null;
  return parsed.data.verified;
}

/** Only the live, exact machine can verify; a sync token alone cannot mint proof. */
export function createRabbitTemplateSessionRoutes(options: { db: PlatformDB | null; platformSecret: string; now?: () => number }) {
  const app = new Hono();
  const now = options.now ?? Date.now;
  app.post('/internal/containers/:handle/rabbit-template-sessions/verify',
    bodyLimit({ maxSize: 2048, onError: c => c.json({ error: 'Forbidden' }, 403) }), async c => {
      c.header('Cache-Control', 'private, no-store');
      const forbidden = () => c.json({ error: 'Forbidden' }, 403);
      const slots = c.req.queries('runtimeSlot');
      if (!slots || slots.length !== 1 || options.platformSecret.length < 32) return forbidden();
      try {
        const tuple = RabbitTemplateSessionTupleSchema.safeParse(await c.req.json());
        if (!tuple.success || tuple.data.runtimeSlot !== slots[0]) return forbidden();
        const verified = verifyProof(c.req.header(RABBIT_TEMPLATE_SESSION_HEADER), tuple.data, options.platformSecret, now());
        if (!verified) return forbidden();
        const machine = await authenticateStoreMachine(c, options.db, options.platformSecret);
        if (machine.ownerId !== verified.ownerId || machine.machineId !== verified.machineId || verified.expiresAt <= now()) return forbidden();
        return c.json({ verified });
      } catch (error: unknown) {
        if (!(error instanceof SyntaxError) && !(error instanceof Error && error.name === 'StoreError')) {
          console.warn('[rabbit-template-session] verification unavailable', error instanceof Error ? error.name : 'UnknownError');
        }
        return forbidden();
      }
    });
  return app;
}
