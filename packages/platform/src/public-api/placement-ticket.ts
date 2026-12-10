import { createHmac } from 'node:crypto';
import { placementOperation, PLACEMENT_TICKET_HEADER } from '@matrix-os/contracts/mission-placements';
import { timingSafeTokenEquals } from '../platform-token.js';
import type { AppDomainIdentity } from '../session-routing-identity.js';

const LIFETIME_SECONDS = 20;
function signature(secret: string, owner: string, handle: string, slot: string, operation: string, expires: number) {
  return createHmac('sha256', secret).update(JSON.stringify(['mission-placements-v1', owner, handle, slot, operation, expires])).digest('hex');
}

/** Only the platform mints and redeems this single-purpose, short-lived inventory grant. */
export function attachPlacementTicket(headers: Headers, method: string, path: string, identity: AppDomainIdentity,
  target: { handle: string; runtimeSlot: string; clerkUserId: string }, secret: string, now = Date.now()) {
  if (!secret || method !== 'POST' || identity.source !== 'auth' || !identity.userId || identity.userId !== target.clerkUserId || !path.startsWith('/api/v1/')) return;
  const operation = path.slice('/api/v1/'.length);
  if (!placementOperation(operation)) return;
  const expires = Math.min(Math.floor(now / 1000) + LIFETIME_SECONDS, identity.sessionExpiresAt ?? Infinity);
  if (expires <= Math.floor(now / 1000)) return;
  headers.set(PLACEMENT_TICKET_HEADER, `${expires}.${signature(secret, identity.userId, target.handle, target.runtimeSlot, operation, expires)}`);
}

export function verifyPlacementTicket(ticket: string, secret: string, owner: string, handle: string, slot: string, operation: string, now = Date.now()) {
  const match = /^(\d{10})\.([0-9a-f]{64})$/.exec(ticket);
  if (!secret || !match || !placementOperation(operation)) return false;
  const expires = Number(match[1]);
  const at = Math.floor(now / 1000);
  return expires > at && expires <= at + LIFETIME_SECONDS && timingSafeTokenEquals(match[2], signature(secret, owner, handle, slot, operation, expires));
}
