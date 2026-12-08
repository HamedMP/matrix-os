import { createHmac, randomBytes } from 'node:crypto';
import type { Agent } from 'undici';
import { getUserMachine, type PlatformDB } from '../db.js';
import { buildPlatformSyncVerificationToken } from '../platform-token.js';
import { resolveSiteMachineUpstream } from '../sites/machine-upstream.js';
import type { SubstrateRegistry } from '../substrates/registry.js';
import type { PublicLinkRow } from './store.js';

export const RELAY_PATH = '/api/internal/discovery/respondent';
export const RELAY_TIMEOUT_MS = 10_000;
export const RELAY_RESPONSE_MAX_BYTES = 512 * 1024;

/**
 * The gateway verifies exactly this (packages/gateway/src/discovery/routes/respondent.ts): HMAC over
 * `<timestamp>.<body>` with a key derived for this purpose only from the machine's runtime token.
 */
export function signRelay(token: string, timestamp: string, raw: string): string {
  const key = createHmac('sha256', token).update('matrix-discovery-relay-v1').digest();
  return createHmac('sha256', key).update(`${timestamp}.${raw}`).digest('hex');
}

export type RelayOutcome = { ok: true; status: number; body: unknown } | { ok: false; status: number; code: string };

export interface DiscoveryRelay {
  forward(link: PublicLinkRow, body: Record<string, unknown>): Promise<RelayOutcome>;
}

async function boundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > RELAY_RESPONSE_MAX_BYTES) { await reader.cancel(); return null; }
      parts.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(parts, size).toString('utf8'));
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

const PASS_THROUGH_CODES = new Set(['invalid_request', 'not_found', 'forbidden', 'revision_conflict', 'discovery_link_expired', 'discovery_capacity', 'payload_too_large']);

/**
 * Forwards a respondent action to the programme's host computer (spec 2790 A3),
 * signed with that machine's runtime-bound token over the exact body, with a
 * fresh single-use id. An offline machine answers 503 ("This interview is paused").
 */
export function createDiscoveryRelay(options: { db: PlatformDB; platformSecret: string; dispatcher?: Agent; substrates?: SubstrateRegistry; fetch?: typeof fetch; now?: () => number }): DiscoveryRelay {
  const doFetch = options.fetch ?? fetch;
  return {
    async forward(link, body) {
      const machine = await getUserMachine(options.db, link.machine_id);
      const upstream = machine ? resolveSiteMachineUpstream(machine, RELAY_PATH, options) : null;
      if (!machine || !upstream) return { ok: false, status: 503, code: 'unavailable' };
      const timestamp = String((options.now ?? Date.now)());
      const raw = JSON.stringify({ ...body, jti: randomBytes(16).toString('hex'), programmeId: link.programme_id, interviewId: link.interview_id });
      const token = buildPlatformSyncVerificationToken({ handle: machine.handle, machineId: machine.machineId, runtimeSlot: machine.runtimeSlot }, options.platformSecret, machine.runtimeTokenEpoch);
      const headers = upstream.headers;
      headers.set('content-type', 'application/json');
      headers.set('x-matrix-discovery-timestamp', timestamp);
      headers.set('x-matrix-discovery-signature', signRelay(token, timestamp, raw));
      let response: Response;
      try {
        response = await doFetch(upstream.url, {
          method: 'POST', headers, body: raw, redirect: 'error', signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
          ...(upstream.dispatcher ? { dispatcher: upstream.dispatcher } : {}),
        } as RequestInit);
      } catch (error: unknown) {
        console.warn('[discovery] relay failed', error instanceof Error ? error.name : 'UnknownError');
        return { ok: false, status: 503, code: 'unavailable' };
      }
      const parsed = await boundedJson(response);
      if (response.ok) return parsed === null ? { ok: false, status: 503, code: 'unavailable' } : { ok: true, status: response.status, body: parsed };
      const code = parsed && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string' ? (parsed as { error: string }).error : '';
      // Only respondent-safe codes pass through; anything else (auth, server errors) is a generic pause.
      return PASS_THROUGH_CODES.has(code) ? { ok: false, status: response.status, code } : { ok: false, status: 503, code: 'unavailable' };
    },
  };
}
