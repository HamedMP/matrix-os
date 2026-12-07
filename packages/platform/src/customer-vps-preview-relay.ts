import { z } from 'zod/v4';
import { getUserMachine, type PlatformDB } from './db.js';
import { logCustomerVpsError } from './customer-vps-errors.js';
import { PreviewRuntimeSlotSchema } from './customer-vps-schema.js';
import { readBoundedHostJson } from './speech/host-readiness.js';
import type { SubstrateRegistry } from './substrates/registry.js';
import { runtimeHostChannel } from './substrates/runtime-host-channel.js';

/**
 * Operator relay for the preview workflow's bounded host checks on a metal
 * preview (spec 2712). The workflow already holds the platform secret, from
 * which the runtime bearer for any handle derives, and on Hetzner it calls the
 * VM's `/api/terminal/run` on its public IPv4; a metal VM has none. This adds
 * reachability, not authority: only a running metal preview with the exact
 * handle and machine id, only the fixed terminal-run path, bounded in size
 * and time, and a sleeping VM is never woken.
 */

export const PREVIEW_RELAY_BODY_LIMIT = 64 * 1024;
const RELAY_TIMEOUT_MS = 75_000;
const RELAY_RESPONSE_MAX_BYTES = 1024 * 1024;

export const PreviewTerminalRunRequestSchema = z.object({
  handle: PreviewRuntimeSlotSchema,
  machineId: z.uuid(),
  // The guest's terminal-run API caps each argument at 4096 characters.
  command: z.array(z.string().min(1).max(4096)).min(1).max(16),
  timeoutMs: z.number().int().min(1_000).max(60_000),
}).strict();

export type PreviewTerminalRunRequest = z.output<typeof PreviewTerminalRunRequestSchema>;

export type PreviewTerminalRunResult =
  | { status: 200; body: unknown }
  | { status: 404; body: { error: 'Not found' } }
  | { status: 502; body: { error: 'Runtime unavailable' } };

export type PreviewTerminalRunRelay = (request: PreviewTerminalRunRequest) => Promise<PreviewTerminalRunResult>;

const NOT_FOUND = { status: 404, body: { error: 'Not found' } } as const;
const UNAVAILABLE = { status: 502, body: { error: 'Runtime unavailable' } } as const;

export function createPreviewTerminalRunRelay(options: {
  db: PlatformDB;
  platformSecret: string;
  substrates?: Pick<SubstrateRegistry, 'resolveUpstream'>;
  fetchImpl?: typeof fetch;
}): PreviewTerminalRunRelay {
  return async (request) => {
    const machine = await getUserMachine(options.db, request.machineId);
    if (!machine || machine.deletedAt || machine.substrate !== 'metal' || machine.provisioningClass !== 'preview'
      || machine.status !== 'running' || machine.handle !== request.handle || machine.runtimeSlot !== request.handle) {
      return NOT_FOUND;
    }
    const send = runtimeHostChannel({
      platformSecret: options.platformSecret, substrates: options.substrates,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    }, machine);
    if (!send) return UNAVAILABLE;
    try {
      const answer = await send({
        method: 'POST', path: '/api/terminal/run', timeoutMs: RELAY_TIMEOUT_MS,
        body: JSON.stringify({ command: request.command, timeoutMs: request.timeoutMs }),
      });
      if (answer.asleep) return UNAVAILABLE;
      const body = await readBoundedHostJson(answer.response, RELAY_RESPONSE_MAX_BYTES);
      return body === undefined ? UNAVAILABLE : { status: 200, body };
    } catch (err: unknown) {
      logCustomerVpsError(`preview terminal relay failed machineId=${machine.machineId}`, err);
      return UNAVAILABLE;
    }
  };
}
